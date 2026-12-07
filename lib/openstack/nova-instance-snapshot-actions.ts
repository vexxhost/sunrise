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
import { discoverComputeCapabilities } from "./capabilities-server";
import { microversionSupport } from "./capabilities";
import { getServiceEndpoint } from "./catalog";
import { executeOpenStackMutation } from "./mutations";
import {
  instanceSnapshotBlocker,
  novaSnapshotName,
  NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION,
  snapshotImageStatus,
} from "./nova-instance-snapshot";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { normalizeServerDeviceName } from "./server-volumes";

const nova = { serviceType: "compute", serviceName: "nova" } as const;
const glance = { serviceType: "image", serviceName: "glance" } as const;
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
});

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
): Promise<MutationResult<{ imageId: string }>> {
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
      if (!verifiedDataVolumes(server, volumeAttachments)) {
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
    invalidates: ["/compute/images", "/compute/instances"],
    successMessage: "Instance snapshot requested.",
    transform: (payload) => ({
      imageId: createResponse.parse(payload).image_id,
    }),
  });
  if (
    !result.ok &&
    ["network-error", "invalid-response", "service-error"].includes(
      result.error.code,
    )
  ) {
    return mutationFailure(
      {
        ...result.error,
        message:
          "Nova did not confirm the snapshot request. Check Images before submitting it again.",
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
): Promise<MutationResult<z.output<typeof snapshotImageStatus>>> {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid snapshot image ID.",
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
    return mutationSuccess({
      data: image.status,
      message: "Snapshot status loaded.",
      scope: active,
    });
  } catch (error) {
    return readFailure(active, error, "the snapshot image");
  }
}
