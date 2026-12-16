"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { parseInput } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { compareMicroversions } from "./capabilities";
import { cinderDetailApiVersion } from "./capabilities-server";
import {
  cinderVolumeId,
  cinderVolumeIdentity,
  cinderVolumeService,
  getCinderVolumeReadContext,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import {
  CINDER_VOLUME_TYPE_ID_MICROVERSION,
  cinderRetypePublicType,
  cinderRetypeTypeId,
  cinderVolumeRetypeTarget,
} from "./cinder-volume-retype-receipt";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { isAvailableDetachedVolume } from "./storage-lifecycle";

const retypeInput = cinderVolumeRetypeTarget
  .extend({ id: cinderVolumeId })
  .refine(
    ({ previousTypeId, targetTypeId }) => previousTypeId !== targetTypeId,
    { message: "Choose a different volume type." },
  );
const observedVolume = cinderVolumeIdentity.extend({
  volume_type_id: cinderRetypeTypeId,
});
const preflight = z.object({
  volume: observedVolume.extend({
    name: z.string().nullish(),
    attachments: z.array(z.unknown()),
    multiattach: z.boolean(),
    group_id: z.string().nullish(),
    consistencygroup_id: z.string().nullish(),
  }),
});
const observation = z.object({ volume: observedVolume });
const targetType = z.object({ volume_type: cinderRetypePublicType });
const snapshotPage = z.object({
  snapshots: z.array(z.unknown()),
  snapshots_links: z.array(z.unknown()).optional(),
});

async function retypeContext(scope: MutationScope) {
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context;
  const { active } = context;
  const apiVersion = await cinderDetailApiVersion(active.regionId);
  const microversion = /^volume (3\.\d+)$/.exec(apiVersion)?.[1];
  if (
    !microversion ||
    compareMicroversions(microversion, CINDER_VOLUME_TYPE_ID_MICROVERSION) < 0
  ) {
    return {
      ok: false as const,
      result: mutationFailure(
        {
          code: "service-unavailable",
          message: "Cinder cannot report volume type IDs in this region.",
          retryable: false,
        },
        active,
      ),
    };
  }
  const request = {
    ...cinderVolumeService,
    apiVersion,
    regionId: active.regionId!,
    errorMode: "throw",
  } as const;
  return {
    ok: true as const,
    active,
    apiVersion,
    read: (path: string) => openstackRequest({ ...request, path }),
  };
}

function readFailure(scope: MutationScope, error: unknown) {
  unstable_rethrow(error);
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "verify the volume type change")
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message:
            "Could not verify the volume type change. Refresh the volume and try again.",
          retryable: error instanceof OpenStackConnectionError,
        },
    scope,
  );
}

function volumeNotFound(scope: MutationScope) {
  return mutationFailure(
    {
      code: "not-found",
      message: "Could not verify the volume in this project.",
      retryable: false,
    },
    scope,
  );
}

function retypeConflict(scope: MutationScope, message: string) {
  return mutationFailure({ code: "conflict", message, retryable: true }, scope);
}

function retypeSourceConflict(
  volume: z.output<typeof preflight>["volume"],
  previousTypeId: string,
) {
  if (
    !isAvailableDetachedVolume(volume) ||
    volume.group_id ||
    volume.consistencygroup_id
  ) {
    return "Only available, detached volumes outside a volume group can change type here.";
  }
  if (volume.volume_type_id !== previousTypeId) {
    return "The volume type changed. Refresh the volume before choosing a new type.";
  }
}

export async function retypeCinderVolume(scope: MutationScope, input: unknown) {
  const parsed = parseInput(retypeInput, input, scope);
  if (!parsed.ok) return parsed.result;
  const { id, previousTypeId, targetTypeId } = parsed.value;
  const path = `/volumes/${id}`;

  try {
    const context = await retypeContext(scope);
    if (!context.ok) return context.result;
    const { active, apiVersion, read } = context;
    const { volume } = preflight.parse(await read(path));
    if (!matchesCinderVolume(volume, id, active.projectId))
      return volumeNotFound(active);

    const sourceConflict = retypeSourceConflict(volume, previousTypeId);
    if (sourceConflict) return retypeConflict(active, sourceConflict);

    const type = targetType.safeParse(await read(`/types/${targetTypeId}`)).data
      ?.volume_type;
    if (!type || type.id !== targetTypeId) {
      return mutationFailure(
        {
          code: "not-found",
          message: "This volume type is not an available retype target.",
          retryable: false,
        },
        active,
      );
    }
    if (type.multiattach !== volume.multiattach) {
      return retypeConflict(
        active,
        "Choose a type that preserves the volume's multiattach capability.",
      );
    }
    const query = new URLSearchParams({ volume_id: id, limit: "1" });
    const { snapshots, snapshots_links } = snapshotPage.parse(
      await read(`/snapshots/detail?${query}`),
    );
    if (snapshots.length || snapshots_links?.length) {
      return retypeConflict(
        active,
        "Only volumes without snapshots can change type here.",
      );
    }

    const { volume: current } = preflight.parse(await read(path));
    if (!matchesCinderVolume(current, id, active.projectId))
      return volumeNotFound(active);
    const currentConflict = retypeSourceConflict(current, previousTypeId);
    if (currentConflict) return retypeConflict(active, currentConflict);
    if (type.multiattach !== current.multiattach) {
      return retypeConflict(
        active,
        "The volume's multiattach capability changed. Refresh the volume before trying again.",
      );
    }

    return await executeOpenStackMutation({
      ...cinderVolumeService,
      apiVersion,
      scope: active,
      actionLabel: "change this volume's type",
      method: "POST",
      path: `${path}/action`,
      body: {
        "os-retype": { new_type: targetTypeId, migration_policy: "never" },
      },
      invalidates: ["/compute/volumes", `/compute/volumes/${id}`],
      successMessage: "Volume type change requested.",
      transform: (_, status) => {
        if (status !== 202)
          throw new Error("Cinder did not acknowledge the volume type change");
        return {
          id,
          name: current.name?.trim().slice(0, 255) || "Unnamed volume",
          previousTypeId,
          targetTypeId,
        };
      },
    });
  } catch (error) {
    return readFailure(scope, error);
  }
}

export async function getCinderVolumeRetypeStatus(
  scope: MutationScope,
  input: unknown,
) {
  const parsed = parseInput(retypeInput, input, scope);
  if (!parsed.ok) return parsed.result;
  const { id, previousTypeId, targetTypeId } = parsed.value;

  try {
    const context = await retypeContext(scope);
    if (!context.ok) return context.result;
    const { active, read } = context;
    const { volume } = observation.parse(await read(`/volumes/${id}`));
    if (!matchesCinderVolume(volume, id, active.projectId))
      return volumeNotFound(active);

    const settled = volume.status === "available" || volume.status === "in-use";
    const data: OperationReadback =
      settled && volume.volume_type_id === targetTypeId
        ? "succeeded"
        : volume.status === "error" && volume.volume_type_id === previousTypeId
          ? "failed"
          : volume.status === "retyping" ||
              (settled && volume.volume_type_id === previousTypeId)
            ? "pending"
            : "unverified";
    return mutationSuccess({
      scope: active,
      data,
      message: "Volume type change checked.",
    });
  } catch (error) {
    return readFailure(scope, error);
  }
}
