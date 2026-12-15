"use server";

import { unstable_rethrow } from "next/navigation";
import { getServicePolicy } from "@/lib/deployment-config";
import { microversionSupport } from "@/lib/openstack/capabilities";
import {
  CINDER_BASELINE_MICROVERSION,
  CINDER_IN_USE_SNAPSHOT_MICROVERSION,
  discoverBlockStorageCapabilities,
  discoverComputeCapabilities,
  NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION,
} from "@/lib/openstack/capabilities-server";
import { guardMutationContext } from "@/lib/mutation-context";
import { parseInput, validationFailure } from "@/lib/mutation-input";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  OpenStackConnectionError,
  OpenStackRequestError,
} from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import type { Snapshot, Volume } from "@/types/openstack";
import { z } from "zod";
import { volumeMetadataSchema } from "./cinder-volume-metadata";
import { cinderVolumeSize } from "./cinder-volume-extend-receipt";
import { isAvailableDetachedVolume } from "./storage-lifecycle";

const CINDER_SERVICE = {
  serviceType: "volumev3",
  serviceName: "cinder",
} as const;
const NOVA_SERVICE = {
  serviceType: "compute",
  serviceName: "nova",
} as const;
const CINDER_API_VERSION = `volume ${CINDER_BASELINE_MICROVERSION}`;
const NOVA_API_VERSION = "compute 2.79";

const resourceIdSchema = z.string().trim().min(1).max(255);
const optionalText = z.string().trim().max(255).optional();
const volumeCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(255).optional(),
    size: z.coerce.number().pipe(cinderVolumeSize),
    availabilityZone: optionalText,
    volumeType: optionalText,
    metadata: volumeMetadataSchema.optional(),
    snapshotId: z.uuid().toLowerCase().optional(),
    sourceVolumeId: z.uuid().toLowerCase().optional(),
  })
  .refine(
    ({ snapshotId, sourceVolumeId }) => !snapshotId || !sourceVolumeId,
    "Select either a source volume or a snapshot.",
  )
  .refine(
    ({ snapshotId, sourceVolumeId, volumeType, availabilityZone }) =>
      (!snapshotId && !sourceVolumeId) || (!volumeType && !availabilityZone),
    "Cinder selects the volume type and availability zone when creating from a source.",
  );
const volumeCreationSourceFields = z.object({
  id: z.uuid().toLowerCase(),
  status: z.string(),
  size: z.int().positive(),
});
const snapshotCreationSourceSchema = z
  .object({
    snapshot: volumeCreationSourceFields.extend({
      "os-extended-snapshot-attributes:project_id": z.string().nullish(),
    }),
  })
  .transform(({ snapshot }) => ({
    id: snapshot.id,
    size: snapshot.size,
    owner: snapshot["os-extended-snapshot-attributes:project_id"],
    ready: snapshot.status === "available",
  }));
const volumeCloneSourceSchema = z
  .object({
    volume: volumeCreationSourceFields.extend({
      attachments: z.array(z.unknown()),
      "os-vol-tenant-attr:tenant_id": z.string().nullish(),
    }),
  })
  .transform(({ volume }) => ({
    id: volume.id,
    size: volume.size,
    owner: volume["os-vol-tenant-attr:tenant_id"],
    ready: isAvailableDetachedVolume(volume),
  }));
type VolumeCreationSource = { kind: "snapshot" | "volume"; id: string };
const volumeUpdateSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).default(""),
});
const snapshotCreateSchema = z.object({
  volumeId: resourceIdSchema,
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).optional(),
});
const volumeAttachSchema = z.object({
  volumeId: resourceIdSchema,
  serverId: resourceIdSchema,
  deleteOnTermination: z.boolean().default(false),
  tag: z
    .string()
    .trim()
    .max(60)
    .regex(
      /^[A-Za-z0-9_.-]*$/,
      "Use letters, numbers, periods, underscores, or hyphens.",
    )
    .optional(),
});
const volumeDetachSchema = z.object({
  volumeId: resourceIdSchema,
  serverId: resourceIdSchema,
});
const volumeAttachmentUpdateSchema = volumeDetachSchema.extend({
  deleteOnTermination: z.boolean(),
});

export type CreateVolumeInput = z.input<typeof volumeCreateSchema>;
export type UpdateVolumeInput = z.input<typeof volumeUpdateSchema>;
export type CreateSnapshotInput = z.input<typeof snapshotCreateSchema>;
export type AttachVolumeInput = z.input<typeof volumeAttachSchema>;
export type DetachVolumeInput = z.input<typeof volumeDetachSchema>;
export type UpdateVolumeAttachmentInput = z.input<
  typeof volumeAttachmentUpdateSchema
>;

function parseResourceId(scope: MutationScope, id: string) {
  return parseInput(resourceIdSchema, id, scope);
}

function unsupportedCapability(scope: MutationScope, message: string) {
  return mutationFailure(
    {
      code: "service-unavailable",
      message,
      retryable: false,
    },
    scope,
  );
}

async function snapshotRequestOptions(scope: MutationScope, volumeId: string) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return { ok: false, result: guarded.result } as const;

  const activeScope = guarded.context.scope;
  const [payload, capabilities] = await Promise.all([
    openstackRequest<{ volume?: { status?: unknown } }>({
      apiVersion: CINDER_API_VERSION,
      regionId: activeScope.regionId!,
      ...CINDER_SERVICE,
      path: `/volumes/${encodeURIComponent(volumeId)}`,
    }),
    discoverBlockStorageCapabilities(activeScope.regionId!),
  ]);
  const status = payload?.volume?.status;
  if (typeof status !== "string") {
    return {
      ok: false,
      result: mutationFailure(
        {
          code: "service-error",
          message:
            "The volume status could not be verified. Refresh and try again.",
          retryable: true,
        },
        activeScope,
      ),
    } as const;
  }
  if (status !== "available" && status !== "in-use") {
    return {
      ok: false,
      result: validationFailure(
        activeScope,
        "Only available or attached volumes can be snapshotted.",
      ),
    } as const;
  }

  const baselineSupport = microversionSupport(
    capabilities,
    CINDER_BASELINE_MICROVERSION,
    "Creating volume snapshots",
  );
  if (baselineSupport.status === "unsupported") {
    return {
      ok: false,
      result: unsupportedCapability(activeScope, baselineSupport.message),
    } as const;
  }

  if (status === "available") {
    return {
      ok: true,
      apiVersion: `volume ${baselineSupport.requestedMicroversion ?? CINDER_BASELINE_MICROVERSION}`,
      force: undefined,
    } as const;
  }

  const modernSupport = microversionSupport(
    capabilities,
    CINDER_IN_USE_SNAPSHOT_MICROVERSION,
    "Creating snapshots of attached volumes without the legacy force flag",
  );
  if (modernSupport.status !== "unsupported") {
    return {
      ok: true,
      apiVersion: `volume ${modernSupport.requestedMicroversion ?? CINDER_IN_USE_SNAPSHOT_MICROVERSION}`,
      force: undefined,
    } as const;
  }

  return {
    ok: true,
    apiVersion: `volume ${baselineSupport.requestedMicroversion ?? CINDER_BASELINE_MICROVERSION}`,
    force: true,
  } as const;
}

async function verifyVolumeCreationSource(
  scope: MutationScope,
  source: VolumeCreationSource,
  size: number,
) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return {
      ok: false,
      result: unsupportedCapability(
        active,
        "Block Storage is unavailable in this region.",
      ),
    } as const;
  }
  try {
    const schema =
      source.kind === "snapshot"
        ? snapshotCreationSourceSchema
        : volumeCloneSourceSchema;
    const row = schema.parse(
      await openstackRequest({
        ...CINDER_SERVICE,
        regionId,
        apiVersion: CINDER_API_VERSION,
        path: `/${source.kind}s/${source.id}`,
        errorMode: "throw",
      }),
    );
    if (
      row.id !== source.id ||
      normalizeMutationProjectId(row.owner) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return {
        ok: false,
        result: mutationFailure(
          {
            code: "not-found",
            message: `Could not verify the source ${source.kind} in this project.`,
            retryable: false,
          },
          active,
        ),
      } as const;
    }
    if (!row.ready) {
      return {
        ok: false,
        result: mutationFailure(
          {
            code: "conflict",
            message:
              source.kind === "snapshot"
                ? "The source snapshot must be available to create a volume."
                : "The source volume must be available and detached before it can be cloned.",
            retryable: true,
          },
          active,
        ),
      } as const;
    }
    if (size < row.size) {
      return {
        ok: false,
        result: validationFailure(
          active,
          `Enter a capacity of at least ${row.size} GiB.`,
        ),
      } as const;
    }

    return { ok: true, scope: active } as const;
  } catch (error) {
    unstable_rethrow(error);
    return {
      ok: false,
      result: mutationFailure(
        error instanceof OpenStackRequestError
          ? mutationErrorForStatus(
              error.status,
              `read the source ${source.kind}`,
            )
          : {
              code:
                error instanceof OpenStackConnectionError
                  ? "network-error"
                  : "invalid-response",
              message: `Could not verify the source ${source.kind}. Refresh and try again.`,
              retryable: true,
            },
        active,
      ),
    } as const;
  }
}

export async function createVolumeAction(
  scope: MutationScope,
  input: CreateVolumeInput,
): Promise<MutationResult<{ volumeId?: string }>> {
  const parsed = parseInput(volumeCreateSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;
  const source: VolumeCreationSource | undefined = value.snapshotId
    ? { kind: "snapshot", id: value.snapshotId }
    : value.sourceVolumeId
      ? { kind: "volume", id: value.sourceVolumeId }
      : undefined;
  let activeScope = scope;
  if (source) {
    const verified = await verifyVolumeCreationSource(
      scope,
      source,
      value.size,
    );
    if (!verified.ok) return verified.result;
    activeScope = verified.scope;
  }

  return executeOpenStackMutation<{ volumeId?: string }>({
    actionLabel: "create a volume",
    scope: activeScope,
    ...CINDER_SERVICE,
    path: "/volumes",
    method: "POST",
    apiVersion: CINDER_API_VERSION,
    body: {
      volume: {
        name: value.name,
        description: value.description || undefined,
        size: value.size,
        availability_zone: value.availabilityZone || undefined,
        volume_type: value.volumeType || undefined,
        ...(value.snapshotId ? { snapshot_id: value.snapshotId } : {}),
        ...(value.sourceVolumeId ? { source_volid: value.sourceVolumeId } : {}),
        ...(value.metadata?.length
          ? {
              metadata: Object.fromEntries(
                value.metadata.map(({ key, value }) => [key, value]),
              ),
            }
          : {}),
      },
    },
    invalidates: ["/compute", "/compute/volumes"],
    successMessage: `Volume ${value.name} is being created.`,
    transform: (payload) => {
      if (
        !payload ||
        typeof payload !== "object" ||
        !("volume" in payload) ||
        !payload.volume ||
        typeof payload.volume !== "object"
      ) {
        throw new Error("Cinder did not return the created volume");
      }
      const { id } = payload.volume as { id?: unknown };
      return { volumeId: z.uuid().toLowerCase().safeParse(id).data };
    },
  });
}

export async function updateVolumeAction(
  scope: MutationScope,
  id: string,
  input: UpdateVolumeInput,
): Promise<MutationResult<Volume>> {
  const parsedId = parseResourceId(scope, id);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(volumeUpdateSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  return executeOpenStackMutation<Volume>({
    actionLabel: "edit this volume",
    scope,
    ...CINDER_SERVICE,
    path: `/volumes/${encodeURIComponent(parsedId.value)}`,
    method: "PUT",
    apiVersion: CINDER_API_VERSION,
    body: { volume: parsed.value },
    invalidates: ["/compute/volumes", `/compute/volumes/${parsedId.value}`],
    successMessage: "Volume details updated.",
    transform: (payload) => {
      if (!payload || typeof payload !== "object" || !("volume" in payload)) {
        throw new Error("Cinder did not return the updated volume");
      }
      return payload.volume as Volume;
    },
  });
}

export async function deleteVolumeAction(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<null>> {
  const parsedId = parseResourceId(scope, id);
  if (!parsedId.ok) return parsedId.result;

  return executeOpenStackMutation({
    actionLabel: "delete this volume",
    scope,
    ...CINDER_SERVICE,
    path: `/volumes/${encodeURIComponent(parsedId.value)}`,
    method: "DELETE",
    removedResource: { kind: "volume", id: parsedId.value },
    apiVersion: CINDER_API_VERSION,
    invalidates: [
      "/compute",
      "/compute/volumes",
      `/compute/volumes/${parsedId.value}`,
    ],
    successMessage: "Volume deletion requested.",
  });
}

export async function createSnapshotAction(
  scope: MutationScope,
  input: CreateSnapshotInput,
): Promise<MutationResult<Snapshot>> {
  const parsed = parseInput(snapshotCreateSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;
  const request = await snapshotRequestOptions(scope, value.volumeId);
  if (!request.ok) return request.result;

  return executeOpenStackMutation<Snapshot>({
    actionLabel: "create a volume snapshot",
    scope,
    ...CINDER_SERVICE,
    path: "/snapshots",
    method: "POST",
    apiVersion: request.apiVersion,
    body: {
      snapshot: {
        volume_id: value.volumeId,
        name: value.name,
        description: value.description || undefined,
        force: request.force,
      },
    },
    invalidates: ["/compute", "/compute/snapshots", "/compute/volumes"],
    successMessage: `Snapshot ${value.name} is being created.`,
    transform: (payload) => {
      if (!payload || typeof payload !== "object" || !("snapshot" in payload)) {
        throw new Error("Cinder did not return the created snapshot");
      }
      return payload.snapshot as Snapshot;
    },
  });
}

export async function deleteSnapshotAction(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<null>> {
  const parsedId = parseResourceId(scope, id);
  if (!parsedId.ok) return parsedId.result;

  return executeOpenStackMutation({
    actionLabel: "delete this snapshot",
    scope,
    ...CINDER_SERVICE,
    path: `/snapshots/${encodeURIComponent(parsedId.value)}`,
    method: "DELETE",
    apiVersion: CINDER_API_VERSION,
    invalidates: [
      "/compute",
      "/compute/snapshots",
      `/compute/snapshots/${parsedId.value}`,
    ],
    successMessage: "Snapshot deletion requested.",
  });
}

export async function attachVolumeAction(
  scope: MutationScope,
  input: AttachVolumeInput,
): Promise<MutationResult<null>> {
  const parsed = parseInput(volumeAttachSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;

  return executeOpenStackMutation({
    actionLabel: "attach this volume",
    scope,
    ...NOVA_SERVICE,
    path: `/servers/${encodeURIComponent(value.serverId)}/os-volume_attachments`,
    method: "POST",
    apiVersion: NOVA_API_VERSION,
    body: {
      volumeAttachment: {
        volumeId: value.volumeId,
        delete_on_termination: value.deleteOnTermination,
        tag: value.tag || undefined,
      },
    },
    invalidates: [
      "/compute/instances",
      `/compute/instances/${value.serverId}`,
      "/compute/volumes",
      `/compute/volumes/${value.volumeId}`,
    ],
    successMessage: "Volume attachment requested.",
  });
}

export async function detachVolumeAction(
  scope: MutationScope,
  input: DetachVolumeInput,
): Promise<MutationResult<null>> {
  const parsed = parseInput(volumeDetachSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;

  return executeOpenStackMutation({
    actionLabel: "detach this volume",
    scope,
    ...NOVA_SERVICE,
    path: `/servers/${encodeURIComponent(value.serverId)}/os-volume_attachments/${encodeURIComponent(value.volumeId)}`,
    method: "DELETE",
    apiVersion: NOVA_API_VERSION,
    invalidates: [
      "/compute/instances",
      `/compute/instances/${value.serverId}`,
      "/compute/volumes",
      `/compute/volumes/${value.volumeId}`,
    ],
    successMessage: "Volume detachment requested.",
  });
}

export async function updateVolumeAttachmentAction(
  scope: MutationScope,
  input: UpdateVolumeAttachmentInput,
): Promise<MutationResult<null>> {
  const parsed = parseInput(volumeAttachmentUpdateSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;
  let requestedMicroversion = NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION;
  if (scope.regionId) {
    const capabilities = await discoverComputeCapabilities(scope.regionId);
    const support = microversionSupport(
      capabilities,
      NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION,
      "Changing delete-with-instance behavior",
    );
    if (support.status === "unsupported") {
      return mutationFailure(
        {
          code: "service-unavailable",
          message: support.message,
          retryable: false,
        },
        scope,
      );
    }
    requestedMicroversion =
      support.requestedMicroversion ?? requestedMicroversion;
  }

  return executeOpenStackMutation({
    actionLabel: "update this volume attachment",
    scope,
    ...NOVA_SERVICE,
    path: `/servers/${encodeURIComponent(value.serverId)}/os-volume_attachments/${encodeURIComponent(value.volumeId)}`,
    method: "PUT",
    apiVersion: `compute ${requestedMicroversion}`,
    body: {
      volumeAttachment: {
        volumeId: value.volumeId,
        delete_on_termination: value.deleteOnTermination,
      },
    },
    invalidates: [
      "/compute/instances",
      `/compute/instances/${value.serverId}`,
      "/compute/volumes",
      `/compute/volumes/${value.volumeId}`,
    ],
    successMessage: value.deleteOnTermination
      ? "The volume will be deleted with the instance."
      : "The volume will be preserved when the instance is deleted.",
  });
}
