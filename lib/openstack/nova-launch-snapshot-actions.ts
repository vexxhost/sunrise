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
const snapshot = z.object({
  id: uuid,
  volume_id: uuid,
  status: z.string(),
  name: z.string().nullish(),
  size: z.number().int().positive(),
  "os-extended-snapshot-attributes:project_id": z.string().optional(),
});
const sourceVolume = z.object({
  volume: z.object({
    id: uuid,
    bootable: z.union([z.boolean(), z.string()]),
    volume_type: z.string().nullish(),
    "os-vol-tenant-attr:tenant_id": z.string().optional(),
  }),
});
const snapshotPage = z.object({
  snapshots: z.array(snapshot),
  snapshots_links: z.array(z.object({ rel: z.string() })).optional(),
});
const pageSize = 20;

function ownerMatches(owner: string | undefined, scope: MutationScope) {
  return (
    owner === undefined ||
    normalizeMutationProjectId(owner) ===
      normalizeMutationProjectId(scope.projectId)
  );
}

function snapshotFailure(
  scope: MutationScope,
  message: string,
  code: "validation-failed" | "conflict" | "service-unavailable",
) {
  return mutationFailure(
    { code, message, retryable: code === "conflict" },
    scope,
  );
}

function readFailure(scope: MutationScope, error: unknown, label: string) {
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, label)
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message: `Could not ${label}.`,
          retryable: true,
        },
    scope,
  );
}

export async function listNovaBootSnapshotCandidates(
  scope: MutationScope,
  marker: unknown,
) {
  const parsed = uuid.nullable().safeParse(marker);
  if (!parsed.success)
    return snapshotFailure(
      scope,
      "Invalid snapshot page.",
      "validation-failed",
    );
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return snapshotFailure(
      active,
      "Block Storage is unavailable in this region.",
      "service-unavailable",
    );
  }
  try {
    const params = new URLSearchParams({
      status: "available",
      limit: String(pageSize + 1),
      sort: "created_at:desc,id:desc",
    });
    if (parsed.data) params.set("marker", parsed.data);
    const { snapshots, snapshots_links } = snapshotPage.parse(
      await openstackRequest({
        ...cinder,
        regionId,
        path: `/snapshots/detail?${params}`,
        errorMode: "throw",
      }),
    );
    const page = snapshots.slice(0, pageSize);
    const more =
      snapshots.length > pageSize ||
      snapshots_links?.some(({ rel }) => rel === "next");
    return mutationSuccess({
      data: {
        snapshots: page
          .filter(
            (entry) =>
              entry.status === "available" &&
              ownerMatches(
                entry["os-extended-snapshot-attributes:project_id"],
                active,
              ),
          )
          .map(({ id, name, size }) => ({ id, name, size })),
        nextMarker: more ? (page.at(-1)?.id ?? null) : null,
      },
      message: "Volume snapshots loaded.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, "list volume snapshots");
  }
}

export async function getNovaBootSnapshotAction(
  scope: MutationScope,
  id: unknown,
) {
  const parsedId = uuid.safeParse(id);
  if (!parsedId.success)
    return snapshotFailure(
      scope,
      "Select a valid volume snapshot.",
      "validation-failed",
    );
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return snapshotFailure(
      active,
      "Block Storage is unavailable in this region.",
      "service-unavailable",
    );
  }

  let resource = "verify the volume snapshot";
  try {
    const { snapshot: source } = z.object({ snapshot }).parse(
      await openstackRequest({
        ...cinder,
        regionId,
        path: `/snapshots/${parsedId.data}`,
        errorMode: "throw",
      }),
    );
    if (
      source.id !== parsedId.data ||
      !ownerMatches(
        source["os-extended-snapshot-attributes:project_id"],
        active,
      )
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "use this volume snapshot"),
        active,
      );
    }
    if (source.status !== "available") {
      return snapshotFailure(
        active,
        "The volume snapshot must be available before it can be used to launch an instance.",
        "conflict",
      );
    }
    resource = "verify the snapshot's source volume";
    const { volume } = sourceVolume.parse(
      await openstackRequest({
        ...cinder,
        regionId,
        path: `/volumes/${source.volume_id}`,
        errorMode: "throw",
      }),
    );
    if (
      volume.id !== source.volume_id ||
      !ownerMatches(volume["os-vol-tenant-attr:tenant_id"], active)
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "use this snapshot's source volume"),
        active,
      );
    }
    if (String(volume.bootable).toLowerCase() !== "true") {
      return snapshotFailure(
        active,
        "The snapshot's source volume is not marked bootable.",
        "conflict",
      );
    }
    return mutationSuccess({
      data: {
        id: source.id,
        name: source.name,
        size: source.size,
        volumeType: volume.volume_type,
      },
      message: "Volume snapshot verified.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, resource);
  }
}
