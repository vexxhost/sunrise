"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  CINDER_BASELINE_MICROVERSION,
  discoverComputeCapabilities,
} from "./capabilities-server";
import { microversionSupport } from "./capabilities";
import { getServiceEndpoint } from "./catalog";
import { executeOpenStackMutation } from "./mutations";
import {
  instanceSnapshotBlocker,
  novaSnapshotName,
  NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION,
  snapshotImageStatus,
  unconfirmedInstanceSnapshotMessage,
  unconfirmedVolumeBackedSnapshotMessage,
  type InstanceSnapshotStatus,
} from "./nova-instance-snapshot";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { normalizeServerDeviceName } from "./server-volumes";

const nova = { serviceType: "compute", serviceName: "nova" } as const;
const glance = { serviceType: "image", serviceName: "glance" } as const;
const cinder = {
  serviceType: "volumev3",
  serviceName: "cinder",
  apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
} as const;
const uuid = z.uuid().toLowerCase();
const instanceResponse = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string().min(1),
    status: z.string(),
    image: z.union([z.literal(""), z.object({ id: uuid })]),
    "OS-EXT-SRV-ATTR:root_device_name": z.string().nullish(),
    "OS-EXT-STS:task_state": z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
    "os-extended-volumes:volumes_attached": z.array(z.object({ id: uuid })),
  }),
});
const attachmentResponse = z.object({
  volumeAttachments: z.array(
    z.object({
      volumeId: uuid,
      serverId: uuid,
      device: z.string().nullish(),
    }),
  ),
});
const createResponse = z.object({ image_id: uuid });
const imageResponse = z.object({
  id: uuid,
  owner: z.string(),
  status: snapshotImageStatus,
  block_device_mapping: z.unknown().optional(),
});
const volumeResponse = z.object({
  volume: z.object({
    id: uuid,
    status: z.string(),
    multiattach: z.boolean(),
    "os-vol-tenant-attr:tenant_id": z.string().optional(),
    attachments: z.array(
      z.object({
        volume_id: uuid,
        server_id: uuid,
        device: z.string().nullish(),
      }),
    ),
  }),
});
const cinderSnapshotResponse = z.object({
  snapshot: z.object({
    id: uuid,
    volume_id: uuid,
    status: z.string().regex(/^[a-z][a-z0-9_]*$/),
    "os-extended-snapshot-attributes:project_id": z.string().optional(),
  }),
});
const imageDevices = z.array(
  z.object({
    source_type: z.string(),
    destination_type: z.enum(["local", "volume"]),
    snapshot_id: z.unknown().optional(),
    boot_index: z.number().nullish(),
  }),
);

function bootSnapshotId(mapping: unknown) {
  // Nova serializes block_device_mapping as a Glance image property.
  const parsed = imageDevices.safeParse(
    typeof mapping === "string" ? JSON.parse(mapping) : mapping,
  );
  if (!parsed.success) return null;
  const [root, ...others] = parsed.data.filter(
    (device) => device.destination_type === "volume",
  );
  if (
    others.length ||
    root?.source_type !== "snapshot" ||
    root.boot_index !== 0
  ) {
    return null;
  }
  const id = uuid.safeParse(root.snapshot_id);
  return id.success ? id.data : null;
}

function ownerMatches(owner: string | undefined, scope: MutationScope) {
  // Cinder can omit the owner fields for non-admin readers.
  return (
    owner === undefined ||
    normalizeMutationProjectId(owner) ===
      normalizeMutationProjectId(scope.projectId)
  );
}

function serviceUnavailable(scope: MutationScope, message: string) {
  return mutationFailure(
    { code: "service-unavailable", message, retryable: false },
    scope,
  );
}

function readFailure(scope: MutationScope, error: unknown, resource: string) {
  if (error instanceof OpenStackRequestError) {
    return mutationFailure(
      mutationErrorForStatus(error.status, `read ${resource}`),
      scope,
    );
  }
  return mutationFailure(
    {
      code:
        error instanceof OpenStackConnectionError
          ? "network-error"
          : "invalid-response",
      message: `Could not verify ${resource}.`,
      retryable: true,
    },
    scope,
  );
}

function verifiedDataVolumes(
  server: z.output<typeof instanceResponse>["server"],
  attachments: z.output<typeof attachmentResponse>["volumeAttachments"],
) {
  const root = normalizeServerDeviceName(
    server["OS-EXT-SRV-ATTR:root_device_name"],
  );
  const reported = server["os-extended-volumes:volumes_attached"];
  const remaining = new Set(reported.map(({ id }) => id));
  if (
    !root ||
    remaining.size !== reported.length ||
    attachments.length !== reported.length
  )
    return false;

  // Compare Nova's BDM device names, not the disk names seen inside the guest.
  const devices = new Set([root]);
  return attachments.every(({ volumeId, serverId, device }) => {
    const target = normalizeServerDeviceName(device);
    if (
      serverId !== server.id ||
      !target ||
      devices.has(target) ||
      !remaining.delete(volumeId)
    )
      return false;
    devices.add(target);
    return true;
  });
}

export async function createInstanceSnapshotAction(
  scope: MutationScope,
  id: unknown,
  inputName: unknown,
): Promise<MutationResult<{ imageId: string; bootVolumeId: string | null }>> {
  const parsedId = uuid.safeParse(id);
  const name = novaSnapshotName.safeParse(inputName);
  if (!parsedId.success || !name.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: !parsedId.success
          ? "Select a valid instance."
          : (name.error?.issues[0]?.message ?? "Enter a valid snapshot name."),
        retryable: false,
      },
      scope,
    );
  }

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (
    !isServiceEnabled(getServicePolicy(), "image", regionId) ||
    !(await getServiceEndpoint(
      regionId,
      glance.serviceType,
      glance.serviceName,
      guarded.context.projectToken!,
    ))
  ) {
    return serviceUnavailable(active, "Images are unavailable in this region.");
  }

  const capabilities = await discoverComputeCapabilities(regionId);
  const support = microversionSupport(
    capabilities,
    NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION,
    "Creating instance snapshots",
  );
  if (support.status === "unsupported")
    return serviceUnavailable(active, support.message);
  const apiVersion = `compute ${support.requestedMicroversion ?? NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION}`;

  const path = `/servers/${parsedId.data}`;
  let bootVolumeId: string | null = null;
  try {
    const { server } = instanceResponse.parse(
      await openstackRequest({
        ...nova,
        apiVersion,
        regionId,
        path,
        errorMode: "throw",
      }),
    );
    if (
      server.id !== parsedId.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "snapshot this instance"),
        active,
      );
    }
    const blocker = instanceSnapshotBlocker(server);
    if (blocker) {
      return mutationFailure(
        { code: "conflict", message: blocker, retryable: true },
        active,
      );
    }
    if (server["os-extended-volumes:volumes_attached"].length > 0) {
      const { volumeAttachments } = attachmentResponse.parse(
        await openstackRequest({
          ...nova,
          apiVersion,
          regionId,
          path: `${path}/os-volume_attachments`,
          errorMode: "throw",
        }),
      );
      if (server.image === "") {
        const [attachment] = volumeAttachments;
        const root = normalizeServerDeviceName(
          server["OS-EXT-SRV-ATTR:root_device_name"],
        );
        const [reported] = server["os-extended-volumes:volumes_attached"];
        const conflict = () =>
          mutationFailure(
            {
              code: "conflict",
              message:
                "Could not verify a single, exclusively attached boot volume. Refresh the instance before trying again.",
              retryable: true,
            },
            active,
          );
        if (
          volumeAttachments.length !== 1 ||
          !root ||
          !reported ||
          !attachment ||
          attachment.serverId !== server.id ||
          attachment.volumeId !== reported.id ||
          normalizeServerDeviceName(attachment.device) !== root
        )
          return conflict();

        if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
          return serviceUnavailable(
            active,
            "Block Storage is unavailable in this region.",
          );
        }
        const { volume } = volumeResponse.parse(
          await openstackRequest({
            ...cinder,
            regionId,
            path: `/volumes/${reported.id}`,
            errorMode: "throw",
          }),
        );
        const [cinderAttachment] = volume.attachments;
        if (
          volume.id !== reported.id ||
          volume.status !== "in-use" ||
          volume.multiattach ||
          !ownerMatches(volume["os-vol-tenant-attr:tenant_id"], active) ||
          volume.attachments.length !== 1 ||
          !cinderAttachment ||
          cinderAttachment.volume_id !== reported.id ||
          cinderAttachment.server_id !== server.id ||
          normalizeServerDeviceName(cinderAttachment.device) !== root
        )
          return conflict();
        bootVolumeId = reported.id;
      } else if (!verifiedDataVolumes(server, volumeAttachments)) {
        return mutationFailure(
          {
            code: "conflict",
            message:
              "Could not verify that all attached volumes are data disks. Refresh the instance before trying again.",
            retryable: true,
          },
          active,
        );
      }
    }
  } catch (error) {
    return readFailure(active, error, "the instance snapshot source");
  }

  const result = await executeOpenStackMutation({
    ...nova,
    apiVersion,
    scope: active,
    actionLabel: "create this instance snapshot",
    method: "POST",
    path: `${path}/action`,
    body: { createImage: { name: name.data } },
    invalidates: [
      "/compute/images",
      "/compute/instances",
      ...(bootVolumeId ? ["/compute/snapshots"] : []),
    ],
    successMessage: "Instance snapshot requested.",
    transform: (payload) => ({
      imageId: createResponse.parse(payload).image_id,
      bootVolumeId,
    }),
  });
  if (
    !result.ok &&
    ((bootVolumeId && result.error.status !== undefined) ||
      ["network-error", "invalid-response", "service-error"].includes(
        result.error.code,
      ))
  ) {
    // Nova can fail after Cinder has accepted a snapshot but before Glance creates the image.
    return mutationFailure(
      {
        ...result.error,
        code: bootVolumeId ? "service-error" : result.error.code,
        message: bootVolumeId
          ? result.error.status === undefined
            ? unconfirmedVolumeBackedSnapshotMessage
            : `${result.error.message} ${unconfirmedVolumeBackedSnapshotMessage}`
          : unconfirmedInstanceSnapshotMessage,
        retryable: false,
      },
      active,
    );
  }
  return result;
}

export async function getInstanceSnapshotStatusAction(
  scope: MutationScope,
  id: unknown,
  expectedBootVolume: unknown,
): Promise<MutationResult<InstanceSnapshotStatus>> {
  const parsed = uuid.safeParse(id);
  const expectedVolume = uuid.nullable().safeParse(expectedBootVolume);
  if (!parsed.success || !expectedVolume.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid snapshot image or boot volume ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "image", regionId)) {
    return serviceUnavailable(active, "Images are unavailable in this region.");
  }
  try {
    const image = imageResponse.parse(
      await openstackRequest({
        ...glance,
        regionId,
        path: `/v2/images/${parsed.data}`,
        errorMode: "throw",
      }),
    );
    if (
      image.id !== parsed.data ||
      normalizeMutationProjectId(image.owner) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "read this snapshot image"),
        active,
      );
    }
    const data: InstanceSnapshotStatus = { imageStatus: image.status };
    if (expectedVolume.data && image.status === "active") {
      data.bootSnapshot = await readBootSnapshot(
        active,
        regionId,
        image.block_device_mapping,
        expectedVolume.data,
      );
    }
    return mutationSuccess({
      data,
      message: "Snapshot status loaded.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, "the snapshot image");
  }
}

async function readBootSnapshot(
  scope: MutationScope,
  regionId: string,
  mapping: unknown,
  volumeId: string,
): Promise<NonNullable<InstanceSnapshotStatus["bootSnapshot"]>> {
  let id;
  try {
    id = bootSnapshotId(mapping);
  } catch {
    id = null;
  }
  if (!id)
    return {
      issue: "The image does not identify a single boot volume snapshot.",
    };
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return { issue: "Block Storage is unavailable in this region." };
  }
  try {
    const { snapshot } = cinderSnapshotResponse.parse(
      await openstackRequest({
        ...cinder,
        regionId,
        path: `/snapshots/${id}`,
        errorMode: "throw",
      }),
    );
    if (
      snapshot.id === id &&
      snapshot.volume_id === volumeId &&
      ownerMatches(
        snapshot["os-extended-snapshot-attributes:project_id"],
        scope,
      )
    ) {
      return { id, status: snapshot.status };
    }
  } catch (error) {
    const result = readFailure(scope, error, "the boot volume snapshot");
    return { issue: result.error.message };
  }
  return {
    issue: "The snapshot does not match the instance's boot volume or project.",
  };
}
