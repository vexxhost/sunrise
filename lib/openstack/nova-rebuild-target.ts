import "server-only";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { microversionSupport } from "./capabilities";
import {
  CINDER_BASELINE_MICROVERSION,
  discoverBlockStorageCapabilities,
  discoverComputeCapabilities,
} from "./capabilities-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { canRebuildServer } from "./server-lifecycle";
import { normalizeServerDeviceName } from "./server-volumes";

const nova = {
  serviceType: "compute",
  serviceName: "nova",
  apiVersion: "compute 2.79",
} as const;
const cinder = {
  serviceType: "volumev3",
  serviceName: "cinder",
  apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
} as const;
const uuid = z.uuid().toLowerCase();
const instanceResponse = z.object({
  server: z.object({
    id: uuid,
    name: z.string().min(1),
    tenant_id: z.string().min(1),
    status: z.string(),
    locked: z.boolean(),
    image: z.union([z.literal(""), z.object({ id: uuid })]),
    "OS-EXT-STS:task_state": z
      .string()
      .nullable()
      .transform((value) => value ?? undefined),
    "OS-EXT-SRV-ATTR:root_device_name": z.string().nullish(),
    "os-extended-volumes:volumes_attached": z.array(z.object({ id: uuid })),
  }),
});
const attachmentResponse = z.object({
  volumeAttachments: z.array(
    z.object({
      volumeId: uuid,
      serverId: uuid,
      device: z.string().nullish(),
      attachment_id: uuid.nullish(),
    }),
  ),
});
const volumeResponse = z.object({
  volume: z.object({
    id: uuid,
    name: z.string().nullish(),
    size: z.number().int().positive(),
    status: z.string(),
    multiattach: z.boolean(),
    "os-vol-tenant-attr:tenant_id": z.string().optional(),
    attachments: z.array(
      z.object({
        volume_id: uuid,
        server_id: uuid,
        device: z.string().nullish(),
        attachment_id: uuid.nullish(),
      }),
    ),
  }),
});

type RebuildTarget = {
  instanceName: string;
  apiVersion: string;
  bootVolume?: { id: string; name: string | null; size: number };
};

export async function readNovaRebuildTarget(
  scope: MutationScope,
  inputId: unknown,
): Promise<MutationResult<RebuildTarget>> {
  const parsed = uuid.safeParse(inputId);
  if (!parsed.success)
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Select a valid instance.",
        retryable: false,
      },
      scope,
    );
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const unavailable = (message: string, retryable = false) =>
    mutationFailure(
      { code: "service-unavailable", message, retryable },
      active,
    );
  const conflict = (message: string) =>
    mutationFailure({ code: "conflict", message, retryable: true }, active);
  const checked = (data: RebuildTarget) =>
    mutationSuccess({
      data,
      scope: active,
      message: "Instance rebuild target verified.",
    });
  const policy = getServicePolicy();
  if (!isServiceEnabled(policy, "compute", regionId))
    return unavailable("Compute is unavailable in this region.");

  const path = `/servers/${parsed.data}`;
  try {
    const { server } = instanceResponse.parse(
      await openstackRequest({ ...nova, regionId, path, errorMode: "throw" }),
    );
    if (
      server.id !== parsed.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "rebuild this instance"),
        active,
      );
    }
    if (!canRebuildServer(server))
      return conflict(
        "The instance must be unlocked and idle before it can be rebuilt.",
      );
    const volumeBacked = server.image === "";
    const attached = server["os-extended-volumes:volumes_attached"];
    const root = normalizeServerDeviceName(
      server["OS-EXT-SRV-ATTR:root_device_name"],
    );
    // The root device is an admin-only attribute under Nova's default policy.
    if (!volumeBacked && (!root || attached.length === 0))
      return checked({
        instanceName: server.name,
        apiVersion: nova.apiVersion,
      });

    const unknownRoot = () =>
      conflict(
        "Could not verify the instance's boot disk. Refresh the instance before trying again.",
      );
    let apiVersion: string = nova.apiVersion;
    if (volumeBacked) {
      if (server.status !== "SHUTOFF")
        return conflict(
          "Stop the volume-backed instance before rebuilding it.",
        );
      if (attached.length !== 1)
        return conflict(
          "Volume-backed rebuild requires exactly one attached boot volume.",
        );
      if (!isServiceEnabled(policy, "volume", regionId))
        return unavailable("Block Storage is unavailable in this region.");
      const [computeCapabilities, cinderCapabilities] = await Promise.all([
        discoverComputeCapabilities(regionId),
        discoverBlockStorageCapabilities(regionId),
      ]);
      const computeSupport = microversionSupport(
        computeCapabilities,
        "2.93",
        "Volume-backed rebuild",
      );
      const storageSupport = microversionSupport(
        cinderCapabilities,
        "3.68",
        "Boot volume reimage",
      );
      for (const support of [computeSupport, storageSupport]) {
        if (support.status === "unsupported")
          return unavailable(support.message);
        if (support.status === "unknown")
          return unavailable(
            "Volume-backed rebuild support could not be verified. Try checking again.",
            true,
          );
      }
      apiVersion = `compute ${computeSupport.requestedMicroversion ?? "2.93"}`;
    }

    const { volumeAttachments } = attachmentResponse.parse(
      await openstackRequest({
        ...nova,
        apiVersion,
        regionId,
        path: `${path}/os-volume_attachments`,
        errorMode: "throw",
      }),
    );
    const ids = new Set(attached.map(({ id }) => id));
    const devices = new Set<string>();
    if (
      ids.size !== attached.length ||
      volumeAttachments.length !== attached.length
    )
      return unknownRoot();
    for (const attachment of volumeAttachments) {
      const device = normalizeServerDeviceName(attachment.device);
      if (
        !device ||
        devices.has(device) ||
        attachment.serverId !== server.id ||
        !ids.delete(attachment.volumeId)
      )
        return unknownRoot();
      devices.add(device);
    }
    if (root && devices.has(root) !== volumeBacked) return unknownRoot();
    if (!volumeBacked)
      return checked({
        instanceName: server.name,
        apiVersion: nova.apiVersion,
      });

    const [{ volumeId, attachment_id: novaAttachmentId }] = volumeAttachments;
    const [novaDevice] = devices;
    // Nova replaces the existing Cinder attachment; legacy or mismatched IDs cannot be reimaged safely.
    if (!novaAttachmentId)
      return conflict(
        "Nova did not report a current boot volume attachment ID.",
      );
    const { volume } = volumeResponse.parse(
      await openstackRequest({
        ...cinder,
        regionId,
        path: `/volumes/${volumeId}`,
        errorMode: "throw",
      }),
    );
    const [attachment] = volume.attachments;
    const owner = volume["os-vol-tenant-attr:tenant_id"];
    if (
      volume.id !== volumeId ||
      volume.status !== "in-use" ||
      volume.multiattach ||
      (owner !== undefined &&
        normalizeMutationProjectId(owner) !==
          normalizeMutationProjectId(active.projectId)) ||
      volume.attachments.length !== 1 ||
      attachment?.server_id !== server.id ||
      attachment.volume_id !== volumeId ||
      attachment.attachment_id !== novaAttachmentId ||
      normalizeServerDeviceName(attachment.device) !== novaDevice
    )
      return conflict(
        "Could not verify that this instance has exclusive access to its boot volume.",
      );
    return checked({
      instanceName: server.name,
      apiVersion,
      bootVolume: {
        id: volume.id,
        name: volume.name ?? null,
        size: volume.size,
      },
    });
  } catch (error) {
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(
            error.status,
            "verify the instance's rebuild target",
          )
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not verify the instance's rebuild target.",
            retryable: true,
          },
      active,
    );
  }
}
