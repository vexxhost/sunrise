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
import {
  cinderVolumeId,
  cinderVolumeIdentity,
  cinderVolumeService,
  getCinderVolumeReadContext,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import {
  isAvailableDetachedVolume,
  volumeBootableFlag,
} from "./storage-lifecycle";

const bootableInput = z.object({ id: cinderVolumeId, bootable: z.boolean() });
const bootablePreflight = z.object({
  volume: cinderVolumeIdentity.extend({
    attachments: z.array(z.unknown()),
    bootable: z.unknown(),
  }),
});

export async function setCinderVolumeBootable(
  scope: MutationScope,
  input: unknown,
) {
  const parsed = parseInput(bootableInput, input, scope);
  if (!parsed.ok) return parsed.result;

  const { id, bootable } = parsed.value;
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const path = `/volumes/${id}`;

  let volume;
  try {
    volume = bootablePreflight.safeParse(await read(`/${id}`)).data?.volume;
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "verify this volume")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not verify this volume. Try again shortly.",
            retryable: true,
          },
      active,
    );
  }

  if (!volume || !matchesCinderVolume(volume, id, active.projectId)) {
    return mutationFailure(
      {
        code: "not-found",
        message: "Could not verify the volume in this project.",
        retryable: false,
      },
      active,
    );
  }

  if (!isAvailableDetachedVolume(volume)) {
    return mutationFailure(
      {
        code: "conflict",
        message:
          "Only available, detached volumes can change bootable status here.",
        retryable: true,
      },
      active,
    );
  }

  const current = volumeBootableFlag(volume.bootable);
  if (current === null) {
    return mutationFailure(
      {
        code: "invalid-response",
        message: "Cinder did not report this volume's bootable status.",
        retryable: true,
      },
      active,
    );
  }

  const message = bootable
    ? "Volume marked bootable."
    : "Volume marked not bootable.";
  if (current === bootable)
    return mutationSuccess({ scope: active, data: null, message });

  return executeOpenStackMutation({
    ...cinderVolumeService,
    scope: active,
    actionLabel: "change this volume's bootable status",
    method: "POST",
    path: `${path}/action`,
    body: { "os-set_bootable": { bootable } },
    invalidates: ["/compute/volumes", `/compute/volumes/${id}`],
    successMessage: message,
    transform: (_, status) => {
      if (status !== 200)
        throw new Error("Cinder did not confirm the bootable status update");
      return null;
    },
  });
}
