"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const cinder = {
  serviceType: "volumev3",
  serviceName: "cinder",
  apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
} as const;
const uuid = z.uuid().toLowerCase();
const volumeSchema = z.object({
  id: uuid,
  name: z.string().nullish(),
  size: z.number().int().positive(),
  status: z.string(),
  bootable: z.union([z.boolean(), z.string()]),
  attachments: z.array(z.unknown()),
  "os-vol-tenant-attr:tenant_id": z.string().optional(),
});
const volumePage = z.object({
  volumes: z.array(volumeSchema),
  volumes_links: z.array(z.object({ rel: z.string() })).optional(),
});
const pageSize = 20;

function isProjectVolume(
  volume: z.infer<typeof volumeSchema>,
  scope: MutationScope,
) {
  const owner = volume["os-vol-tenant-attr:tenant_id"];
  return (
    owner === undefined ||
    normalizeMutationProjectId(owner) ===
      normalizeMutationProjectId(scope.projectId)
  );
}

function isBootCandidate(volume: z.infer<typeof volumeSchema>) {
  return (
    volume.status === "available" &&
    String(volume.bootable).toLowerCase() === "true" &&
    volume.attachments.length === 0
  );
}

async function guardCinderContext(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "volume", active.regionId!)) {
    return {
      ok: false as const,
      result: mutationFailure(
        {
          code: "service-unavailable",
          message: "Block Storage is unavailable in this region.",
          retryable: false,
        },
        active,
      ),
    };
  }
  return guarded;
}

function readFailure(scope: MutationScope, error: unknown, action: string) {
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, action)
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message: `Could not ${action}.`,
          retryable: true,
        },
    scope,
  );
}

export async function listNovaBootVolumeCandidates(
  scope: MutationScope,
  marker: unknown,
) {
  const parsed = uuid.nullable().safeParse(marker);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid volume page.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardCinderContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  try {
    const params = new URLSearchParams({
      status: "available",
      limit: String(pageSize + 1),
      sort: "created_at:desc,id:desc",
    });
    if (parsed.data) params.set("marker", parsed.data);
    const { volumes, volumes_links } = volumePage.parse(
      await openstackRequest({
        ...cinder,
        regionId: active.regionId!,
        path: `/volumes/detail?${params}`,
        errorMode: "throw",
      }),
    );
    const page = volumes.slice(0, pageSize);
    const more =
      volumes.length > pageSize ||
      volumes_links?.some(({ rel }) => rel === "next");
    // Advance on the Cinder page even if none of its volumes are bootable.
    const nextMarker = more ? page.at(-1)?.id : null;
    if (more && (!nextMarker || nextMarker === parsed.data)) {
      return readFailure(active, null, "continue listing bootable volumes");
    }
    return mutationSuccess({
      data: {
        volumes: page
          .filter(
            (entry) => isProjectVolume(entry, active) && isBootCandidate(entry),
          )
          .map(({ id, name, size }) => ({ id, name, size })),
        nextMarker: nextMarker ?? null,
      },
      message: "Bootable volumes loaded.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, "list bootable volumes");
  }
}

export async function getNovaBootVolumeAction(
  scope: MutationScope,
  id: unknown,
) {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Select a valid boot volume.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardCinderContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  try {
    const { volume: source } = z.object({ volume: volumeSchema }).parse(
      await openstackRequest({
        ...cinder,
        regionId: active.regionId!,
        path: `/volumes/${parsed.data}`,
        errorMode: "throw",
      }),
    );
    if (source.id !== parsed.data || !isProjectVolume(source, active)) {
      return mutationFailure(
        mutationErrorForStatus(403, "use this boot volume"),
        active,
      );
    }
    if (!isBootCandidate(source)) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "The boot volume must be available, unattached, and marked bootable.",
          retryable: true,
        },
        active,
      );
    }
    return mutationSuccess({
      data: { id: source.id, name: source.name, size: source.size },
      message: "Boot volume verified.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, "verify the boot volume");
  }
}
