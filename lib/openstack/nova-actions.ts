"use server";

import { unstable_rethrow } from "next/navigation";
import { openstackRequest } from "@/lib/openstack/request-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { getSession } from "@/lib/session";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { parseInput, validationFailure } from "@/lib/mutation-input";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { z } from "zod";
import {
  MAX_NOVA_LAUNCH_NETWORKS,
  MAX_NOVA_LAUNCH_SECURITY_GROUPS,
  isAvailableNovaLaunchPort,
  novaUserDataFits,
  novaUserDataSizeError,
} from "./nova-launch";
import { getNovaBootSnapshotAction } from "./nova-launch-snapshot-actions";
import { getNovaBootVolumeAction } from "./nova-launch-volume-actions";
import {
  MAX_NOVA_CONSOLE_LINES,
  MAX_NOVA_CONSOLE_RESPONSE_MIB,
} from "./nova-console-output";
import { novaLaunchBatchSize, novaLaunchReservationId } from "./nova-launch-reservation";
import { getNovaServerGroup } from "./nova-server-group-actions";
import { resolveNovaHostnameApiVersion } from "./nova-instance-configuration-actions";
import {
  NOVA_CUSTOM_HOSTNAME_SINGLE_INSTANCE,
  novaHostname,
} from "./nova-hostname";
import { NOVA_SERVER_GROUPS_PATH } from "./nova-server-groups";
import { getGlanceImageChoice } from "./glance-image-picker-actions";
import {
  novaBootVolumeImageBlocker,
  novaDiskImageBlocker,
  novaImageDiskGiB,
  novaLaunchImageFlavorBlocker,
} from "./nova-image-source";
import { readNovaRebuildTarget } from "./nova-rebuild-target";
import {
  couldBeUnconfirmedNovaWrite,
  unconfirmedNovaInterfaceAttachmentMessage,
  unconfirmedNovaRebuildMessage,
  unconfirmedNovaResizeMessage,
} from "./nova-mutation-outcome";
import {
  interfaceFixedIpSchema,
  interfaceNetworkSchema,
  isInstanceAttachmentNetwork,
} from "./nova-interface-attachment";
import {
  OpenStackConnectionError,
  OpenStackRequestError,
  OpenStackResponseTooLargeError,
} from "./request";
import {
  canRunServerLifecycleAction,
  canModifyServerAttachments,
  canResizeServer,
  canResolveServerResize,
  MAX_SERVER_LOCK_REASON_LENGTH,
  type ServerLifecycleAction,
} from "./server-lifecycle";
import type {
  InterfaceAttachment,
  Keypair,
  LiveMigrateServerRequest,
  MigrateServerRequest,
  RescueServerRequest,
  Server,
  ServerConsole,
  VncConsoleType,
} from "@/types/openstack";

const SERVICE_TYPE = "compute";
const SERVICE_NAME = "nova";
const API_VERSION = "compute 2.79";

const resourceIdSchema = z.string().trim().min(1).max(255);
const serverIdSchema = z.uuid().toLowerCase();
const lifecycleTargetSchema = z.object({
  server: z.object({
    id: serverIdSchema,
    tenant_id: z.string().min(1),
    status: z.string(),
    locked: z.boolean(),
    locked_reason: z.string().nullish(),
    "OS-EXT-STS:task_state": z
      .string()
      .nullable()
      .transform((value) => value ?? undefined),
  }),
});
const lifecycleOptionsSchema = z.strictObject({
  lockReason: z.string().trim().max(MAX_SERVER_LOCK_REASON_LENGTH).optional(),
  expectedLockReason: z
    .string()
    .max(MAX_SERVER_LOCK_REASON_LENGTH)
    .nullable()
    .optional(),
});
const imageRefSchema = z.uuid().toLowerCase();
const launchFlavorResponse = z.object({
  flavor: z.object({
    id: z.string().min(1),
    ram: z.number().int().positive(),
    disk: z.number().int().nonnegative(),
    "OS-FLV-DISABLED:disabled": z.boolean().optional(),
  }),
});
const serverNameSchema = z.string().trim().min(1).max(255);
const metadataSchema = z
  .record(z.string().trim().min(1).max(255), z.string().max(255))
  .refine((value) => Object.keys(value).length <= 128, {
    message: "Metadata cannot contain more than 128 entries.",
  });
const userDataSchema = z
  .string()
  .refine(novaUserDataFits, novaUserDataSizeError);

function uniqueResourceIds(max: number) {
  return z
    .array(z.uuid().toLowerCase())
    .max(max)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Select each resource at most once.",
    );
}

const launchNetworksSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("selected"),
    ids: uniqueResourceIds(MAX_NOVA_LAUNCH_NETWORKS).refine(
      (ids) => ids.length > 0,
      "Select at least one network.",
    ),
  }),
  z.strictObject({
    mode: z.literal("ports"),
    ids: uniqueResourceIds(MAX_NOVA_LAUNCH_NETWORKS).refine(
      (ids) => ids.length > 0,
      "Select at least one existing port.",
    ),
  }),
  z.strictObject({ mode: z.literal("auto") }),
  z.strictObject({ mode: z.literal("none") }),
]);

const launchServerBaseSchema = z.object({
  name: serverNameSchema,
  hostname: novaHostname.optional(),
  description: z.string().trim().max(255).optional(),
  count: z.number().int().min(1).default(1),
  flavorRef: resourceIdSchema,
  keyName: z.string().trim().max(255).optional(),
  networks: launchNetworksSchema,
  securityGroupIds: uniqueResourceIds(MAX_NOVA_LAUNCH_SECURITY_GROUPS).default(
    [],
  ),
  availabilityZone: z.string().trim().max(255).optional(),
  serverGroupId: z.uuid().toLowerCase().optional(),
  metadata: metadataSchema.default({}),
  userData: userDataSchema.optional(),
  configDrive: z.boolean().default(false),
});

const launchServerSourceSchema = z.discriminatedUnion("bootSource", [
  z.object({
    bootSource: z.literal("image"),
    imageRef: imageRefSchema,
  }),
  z.object({
    bootSource: z.literal("image-volume"),
    imageRef: imageRefSchema,
    volumeSize: z.number().int().min(1),
    volumeType: resourceIdSchema.optional(),
    deleteOnTermination: z.boolean().default(false),
  }),
  z.object({
    bootSource: z.literal("volume"),
    volumeRef: z.uuid().toLowerCase(),
    deleteOnTermination: z.boolean().default(false),
  }),
  z.object({
    bootSource: z.literal("volume-snapshot"),
    snapshotRef: z.uuid().toLowerCase(),
    volumeSize: z.number().int().min(1),
    deleteOnTermination: z.boolean().default(false),
  }),
]);

const launchServerSchema = launchServerBaseSchema
  .and(launchServerSourceSchema)
  .superRefine((value, context) => {
    if (value.hostname && value.count !== 1) {
      context.addIssue({
        code: "custom",
        path: ["hostname"],
        message: NOVA_CUSTOM_HOSTNAME_SINGLE_INSTANCE,
      });
    }
    if (value.networks.mode === "none" && value.securityGroupIds.length) {
      context.addIssue({
        code: "custom",
        path: ["securityGroupIds"],
        message: "Security groups require a network connection.",
      });
    }
    if (value.networks.mode === "ports") {
      if (value.count !== 1) {
        context.addIssue({
          code: "custom",
          path: ["count"],
          message: "Existing ports can launch only one instance.",
        });
      }
      if (value.securityGroupIds.length) {
        context.addIssue({
          code: "custom",
          path: ["securityGroupIds"],
          message: "Existing ports keep their own security groups.",
        });
      }
    }
    if (value.bootSource === "volume" && value.count !== 1) {
      context.addIssue({
        code: "custom",
        path: ["count"],
        message: "An existing boot volume can launch only one instance.",
      });
    }
  });

const rebuildServerSchema = z.object({
  imageRef: imageRefSchema,
  keyName: z.string().trim().max(255).nullable().optional(),
  metadata: metadataSchema.optional(),
  preserveEphemeral: z.boolean().default(false),
  userData: userDataSchema.nullable().optional(),
  bootVolume: z
    .object({ id: z.uuid().toLowerCase(), confirmation: z.string().min(1) })
    .optional(),
});

const keypairSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(
      /^[A-Za-z0-9._-]+$/,
      "Use letters, numbers, periods, underscores, or hyphens.",
    ),
  publicKey: z.string().trim().min(16).max(16_384).optional(),
});

const attachPortSchema = z.object({
  portId: resourceIdSchema,
  serverId: resourceIdSchema,
});
const attachNetworkInterfaceSchema = z.strictObject({
  serverId: serverIdSchema,
  networkId: z.uuid().toLowerCase(),
  fixedIp: interfaceFixedIpSchema.optional(),
});
const resizeTimestamp = z.iso.datetime({ offset: true });
const resizeTargetSchema = lifecycleTargetSchema.extend({
  server: lifecycleTargetSchema.shape.server.extend({ updated: resizeTimestamp }),
});
const resizeServerSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("start"),
    flavorRef: resourceIdSchema,
    reviewedUpdatedAt: resizeTimestamp,
  }),
  z.strictObject({
    kind: z.enum(["confirm", "revert"]),
    reviewedUpdatedAt: resizeTimestamp,
  }),
]);
const serverSecurityGroupSchema = z.object({
  groupName: z.string().trim().min(1).max(255),
});
const consoleOutputLengthSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_NOVA_CONSOLE_LINES)
  .nullable();
const consoleOutputTargetSchema = z.object({
  server: z.object({ id: serverIdSchema, tenant_id: z.string().min(1) }),
});
const consoleOutputResponseSchema = z.object({ output: z.string() });

export type LaunchServerInput = z.input<typeof launchServerSchema>;
export type RebuildServerInput = z.input<typeof rebuildServerSchema>;
export type KeypairInput = z.input<typeof keypairSchema>;
export type AttachPortInput = z.input<typeof attachPortSchema>;
export type AttachNetworkInterfaceInput = z.input<
  typeof attachNetworkInterfaceSchema
>;
export type ResizeServerInput = z.input<typeof resizeServerSchema>;
export type ServerSecurityGroupInput = z.input<
  typeof serverSecurityGroupSchema
>;
function encodeUserData(value?: string | null) {
  return value ? Buffer.from(value, "utf8").toString("base64") : value;
}

async function resolveRegionId(regionId?: string): Promise<string> {
  if (regionId) {
    return regionId;
  }

  const session = await getSession();

  if (!session.regionId) {
    throw new Error("No region available for Nova request");
  }

  return session.regionId;
}

function ensureResponse<T>(payload: T | null, errorMessage: string): T {
  if (!payload) {
    throw new Error(errorMessage);
  }

  return payload;
}

async function performInstanceAction(
  id: string,
  actionBody: Record<string, unknown>,
  regionId?: string,
  apiVersion: string = API_VERSION,
): Promise<void> {
  const resolvedRegion = await resolveRegionId(regionId);

  await openstackRequest({
    regionId: resolvedRegion,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${id}/action`,
    method: "POST",
    apiVersion,
    body: actionBody,
  });
}

async function checkNovaDiskImage(scope: MutationScope, imageId: string) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "image", active.regionId!)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Images are unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }
  try {
    const image = await getGlanceImageChoice(
      { projectId: active.projectId, regionId: active.regionId! },
      imageId,
    );
    const blocker = image
      ? novaDiskImageBlocker(image.source)
      : "The selected image is no longer available as a boot source.";
    return !image || blocker
      ? mutationFailure(
          {
            code: "conflict",
            message: blocker ?? "The selected image is unavailable.",
            retryable: false,
          },
          active,
        )
      : mutationSuccess({
          data: image,
          message: "Selected image verified.",
          scope: active,
        });
  } catch (error) {
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read the selected image")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not verify the selected image.",
            retryable: true,
          },
      active,
    );
  }
}

async function checkNovaLaunchFlavor(scope: MutationScope, flavorId: string) {
  const regionId = scope.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable in this region.",
        retryable: false,
      },
      scope,
    );
  }
  try {
    const { flavor } = launchFlavorResponse.parse(
      await openstackRequest({
        regionId,
        serviceType: SERVICE_TYPE,
        serviceName: SERVICE_NAME,
        apiVersion: API_VERSION,
        path: `/flavors/${encodeURIComponent(flavorId)}`,
        errorMode: "throw",
      }),
    );
    if (flavor.id !== flavorId)
      throw new Error("Nova returned a different flavor.");
    if (flavor["OS-FLV-DISABLED:disabled"]) {
      return validationFailure(scope, "The selected flavor is disabled.");
    }
    return mutationSuccess({
      data: flavor,
      message: "Flavor verified.",
      scope,
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read the selected flavor")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message:
              "Could not verify the selected flavor. No instance was requested.",
            retryable: true,
          },
      scope,
    );
  }
}

const launchPortReadSchema = z.object({
  ports: z.array(
    z.object({
      id: z.uuid().toLowerCase(),
      project_id: z.string().optional(),
      tenant_id: z.string().optional(),
      status: z.string(),
      device_id: z.string(),
      device_owner: z.string(),
    }),
  ),
});

async function checkNovaLaunchPorts(scope: MutationScope, portIds: string[]) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "network", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Networking is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }

  const query = new URLSearchParams({ project_id: active.projectId });
  for (const id of portIds) query.append("id", id);
  try {
    const { ports } = launchPortReadSchema.parse(
      await openstackRequest({
        regionId,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/ports?${query}`,
        errorMode: "throw",
      }),
    );
    const available = new Set(
      ports
        .filter((port) => isAvailableNovaLaunchPort(port, active.projectId))
        .map(({ id }) => id),
    );
    if (!portIds.every((id) => available.has(id))) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "One or more selected ports are no longer available. Refresh the port list and review your selection.",
          retryable: false,
        },
        active,
      );
    }
    return mutationSuccess({
      data: null,
      message: "Selected ports verified.",
      scope: active,
    });
  } catch (error) {
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "check the selected ports")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message:
              "Could not verify the selected ports. No instance was requested.",
            retryable: true,
          },
      active,
    );
  }
}

export async function createServerAction(
  scope: MutationScope,
  input: LaunchServerInput,
): Promise<MutationResult<{ instanceId?: string; reservationId?: string }>> {
  const parsed = parseInput(launchServerSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  const payload = parsed.value;
  let apiVersion = API_VERSION;
  if (payload.hostname) {
    const verified = await resolveNovaHostnameApiVersion(
      scope,
      payload.hostname,
    );
    if (!verified.ok) return verified;
    apiVersion = verified.data;
  }
  if (payload.bootSource === "image" || payload.bootSource === "image-volume") {
    const image = await checkNovaDiskImage(scope, payload.imageRef);
    if (!image.ok) return image;
    const requiredDisk = novaImageDiskGiB(image.data);
    if (
      payload.bootSource === "image-volume" &&
      payload.volumeSize < requiredDisk
    ) {
      return validationFailure(
        image.scope,
        `Enter a boot volume size of at least ${requiredDisk} GiB.`,
      );
    }
    if (
      (payload.bootSource === "image" && requiredDisk > 0) ||
      (image.data.min_ram ?? 0) > 0
    ) {
      const flavor = await checkNovaLaunchFlavor(
        image.scope,
        payload.flavorRef,
      );
      if (!flavor.ok) return flavor;
      const blocker = novaLaunchImageFlavorBlocker(
        image.data,
        flavor.data,
        payload.bootSource,
      );
      if (blocker) return validationFailure(image.scope, blocker);
    }
  }
  if (payload.bootSource === "volume-snapshot") {
    const snapshot = await getNovaBootSnapshotAction(
      scope,
      payload.snapshotRef,
    );
    if (!snapshot.ok) return snapshot;
    if (payload.volumeSize < snapshot.data.size) {
      return validationFailure(
        scope,
        `Enter a boot volume size of at least ${snapshot.data.size} GiB.`,
      );
    }
  }
  const launchPortIds =
    payload.networks.mode === "ports" ? payload.networks.ids : [];
  if (launchPortIds.length) {
    const ports = await checkNovaLaunchPorts(scope, launchPortIds);
    if (!ports.ok) return ports;
  }
  if (payload.bootSource === "volume") {
    const volume = await getNovaBootVolumeAction(scope, payload.volumeRef);
    if (!volume.ok) return volume;
  }
  const serverGroupId = payload.serverGroupId;
  if (serverGroupId) {
    const group = await getNovaServerGroup(scope, serverGroupId);
    if (!group.ok) return group;
  }
  const bootSource =
    payload.bootSource === "image"
      ? { imageRef: payload.imageRef }
      : {
          block_device_mapping_v2: [
            payload.bootSource === "image-volume"
              ? {
                  boot_index: 0,
                  uuid: payload.imageRef,
                  source_type: "image" as const,
                  destination_type: "volume" as const,
                  volume_size: payload.volumeSize,
                  volume_type: payload.volumeType,
                  delete_on_termination: payload.deleteOnTermination,
                }
              : payload.bootSource === "volume-snapshot"
                ? {
                    boot_index: 0,
                    uuid: payload.snapshotRef,
                    source_type: "snapshot" as const,
                    destination_type: "volume" as const,
                    volume_size: payload.volumeSize,
                    delete_on_termination: payload.deleteOnTermination,
                  }
                : {
                    boot_index: 0,
                    uuid: payload.volumeRef,
                    source_type: "volume" as const,
                    destination_type: "volume" as const,
                    delete_on_termination: payload.deleteOnTermination,
                  },
          ],
        };
  const observeBatch = novaLaunchBatchSize.safeParse(payload.count).success;
  return executeOpenStackMutation<{ instanceId?: string; reservationId?: string }>({
    actionLabel: "launch an instance",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: "/servers",
    method: "POST",
    apiVersion,
    body: {
      ...(serverGroupId
        ? { "os:scheduler_hints": { group: serverGroupId } }
        : {}),
      server: {
        name: payload.name,
        ...(payload.hostname ? { hostname: payload.hostname } : {}),
        description: payload.description || undefined,
        flavorRef: payload.flavorRef,
        ...bootSource,
        key_name: payload.keyName || undefined,
        networks:
          payload.networks.mode === "selected"
            ? payload.networks.ids.map((uuid) => ({ uuid }))
            : payload.networks.mode === "ports"
              ? payload.networks.ids.map((port) => ({ port }))
              : payload.networks.mode,
        security_groups: payload.securityGroupIds.length
          ? payload.securityGroupIds.map((id) => ({ name: id }))
          : undefined,
        availability_zone: payload.availabilityZone || undefined,
        metadata: Object.keys(payload.metadata).length
          ? payload.metadata
          : undefined,
        user_data: encodeUserData(payload.userData),
        config_drive: payload.configDrive || undefined,
        min_count: payload.count,
        max_count: payload.count,
        ...(observeBatch ? { return_reservation_id: true } : {}),
      },
    },
    invalidates: [
      "/compute",
      "/compute/instances",
      ...(serverGroupId
        ? [
            NOVA_SERVER_GROUPS_PATH,
            `${NOVA_SERVER_GROUPS_PATH}/${serverGroupId}`,
          ]
        : []),
      ...(payload.bootSource !== "image" ? ["/compute/volumes"] : []),
      ...(launchPortIds.length
        ? [
            "/networking/ports",
            "/networking/topology",
            ...launchPortIds.map((id) => `/networking/ports/${id}`),
          ]
        : []),
    ],
    successMessage:
      payload.count === 1
        ? `Instance ${payload.name} is being created.`
        : `${payload.count} instances are being created.`,
    transform: (responsePayload) => {
      if (observeBatch && responsePayload && typeof responsePayload === "object" &&
        "reservation_id" in responsePayload) {
        return { reservationId: novaLaunchReservationId.safeParse(responsePayload.reservation_id).data };
      }
      if (
        !responsePayload ||
        typeof responsePayload !== "object" ||
        !("server" in responsePayload) ||
        !responsePayload.server ||
        typeof responsePayload.server !== "object"
      ) {
        throw new Error("Nova did not return the created server");
      }

      const { id } = responsePayload.server as { id?: unknown };
      return {
        instanceId:
          payload.count === 1 ? serverIdSchema.safeParse(id).data : undefined,
      };
    },
  });
}

export async function deleteServerAction(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<null>> {
  const parsedId = parseInput(resourceIdSchema, id, scope);
  if (!parsedId.ok) return parsedId.result;

  return executeOpenStackMutation({
    actionLabel: "delete this instance",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(parsedId.value)}`,
    method: "DELETE",
    removedResource: { kind: "instance", id: parsedId.value },
    apiVersion: API_VERSION,
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${parsedId.value}`,
    ],
    successMessage: "Instance deletion requested.",
  });
}

export async function attachPortAction(
  scope: MutationScope,
  input: AttachPortInput,
): Promise<MutationResult<InterfaceAttachment>> {
  const parsed = parseInput(attachPortSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  const { portId, serverId } = parsed.value;
  const result = await executeOpenStackMutation<InterfaceAttachment>({
    actionLabel: "attach this port to the instance",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(serverId)}/os-interface`,
    method: "POST",
    apiVersion: API_VERSION,
    body: { interfaceAttachment: { port_id: portId } },
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${serverId}`,
      "/networking",
      "/networking/topology",
      "/networking/ports",
      `/networking/ports/${portId}`,
    ],
    successMessage: "Port attachment requested.",
    transform: (responsePayload) => {
      if (
        !responsePayload ||
        typeof responsePayload !== "object" ||
        !("interfaceAttachment" in responsePayload) ||
        !responsePayload.interfaceAttachment ||
        typeof responsePayload.interfaceAttachment !== "object" ||
        !("port_id" in responsePayload.interfaceAttachment) ||
        responsePayload.interfaceAttachment.port_id !== portId
      ) {
        throw new Error("Nova did not return the attached interface");
      }
      return responsePayload.interfaceAttachment as InterfaceAttachment;
    },
  });
  return interfaceAttachmentSubmissionResult(result);
}

function interfaceAttachmentSubmissionResult(result: MutationResult<InterfaceAttachment>) {
  if (!result.ok && couldBeUnconfirmedNovaWrite(result.error)) {
    return mutationFailure(
      { ...result.error, message: unconfirmedNovaInterfaceAttachmentMessage, retryable: false },
      result.scope,
    );
  }
  return result;
}

export async function attachNetworkInterfaceAction(
  scope: MutationScope,
  input: AttachNetworkInterfaceInput,
): Promise<MutationResult<InterfaceAttachment>> {
  const parsed = parseInput(attachNetworkInterfaceSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const { serverId, networkId, fixedIp } = parsed.value;
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const policy = getServicePolicy();
  if (
    !isServiceEnabled(policy, "compute", regionId) ||
    !isServiceEnabled(policy, "network", regionId)
  ) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message:
          "Compute and Networking must both be available in this region.",
        retryable: false,
      },
      active,
    );
  }

  const path = `/servers/${serverId}`;
  try {
    const [{ server }, { network }] = await Promise.all([
      openstackRequest({
        regionId,
        serviceType: SERVICE_TYPE,
        serviceName: SERVICE_NAME,
        apiVersion: API_VERSION,
        path,
        errorMode: "throw",
      }).then((payload) => lifecycleTargetSchema.parse(payload)),
      openstackRequest({
        regionId,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/networks/${networkId}`,
        errorMode: "throw",
      }).then((payload) =>
        z.object({ network: interfaceNetworkSchema }).parse(payload),
      ),
    ]);

    if (
      server.id !== serverId ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(403, "attach an interface to this instance"),
        active,
      );
    }
    if (!canModifyServerAttachments(server)) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "This instance is locked or is not in a state that allows interface changes.",
          retryable: false,
        },
        active,
      );
    }
    if (
      network.id !== networkId ||
      !isInstanceAttachmentNetwork(network, active.projectId)
    ) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "The selected network is no longer available for attachment. Refresh and choose a network.",
          retryable: false,
        },
        active,
      );
    }
  } catch (error) {
    return mutationFailure(
      {
        ...(error instanceof OpenStackRequestError
          ? mutationErrorForStatus(error.status, "check the instance and network")
          : {
              code: error instanceof OpenStackConnectionError
                ? "network-error" as const
                : "invalid-response" as const,
              message:
                "Could not verify the current instance and network. No attachment was requested.",
              retryable: true,
            }),
        requestAttempted: false,
      },
      active,
    );
  }

  const result = await executeOpenStackMutation<InterfaceAttachment>({
    actionLabel: "attach a new interface to the instance",
    scope: active,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `${path}/os-interface`,
    method: "POST",
    apiVersion: API_VERSION,
    body: {
      interfaceAttachment: {
        net_id: networkId,
        ...(fixedIp ? { fixed_ips: [{ ip_address: fixedIp }] } : {}),
      },
    },
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${serverId}`,
      "/networking",
      "/networking/topology",
      "/networking/ports",
      `/networking/networks/${networkId}`,
    ],
    successMessage: "New interface attached.",
    transform: (payload) => {
      const { interfaceAttachment } = z
        .object({
          interfaceAttachment: z.object({
            port_id: z.uuid(),
            net_id: z.literal(networkId),
            port_state: z.string(),
            mac_addr: z.string(),
            fixed_ips: z
              .array(z.object({ ip_address: z.string(), subnet_id: z.uuid() }))
              .nullable(),
          }),
        })
        .parse(payload);
      return {
        ...interfaceAttachment,
        fixed_ips: interfaceAttachment.fixed_ips ?? [],
      };
    },
  });
  return interfaceAttachmentSubmissionResult(result);
}

export async function detachPortAction(
  scope: MutationScope,
  input: AttachPortInput,
): Promise<MutationResult<null>> {
  const parsed = parseInput(attachPortSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  const { portId, serverId } = parsed.value;
  return executeOpenStackMutation({
    actionLabel: "detach this port from the instance",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(serverId)}/os-interface/${encodeURIComponent(portId)}`,
    method: "DELETE",
    apiVersion: API_VERSION,
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${serverId}`,
      "/networking",
      "/networking/topology",
      "/networking/ports",
      `/networking/ports/${portId}`,
    ],
    successMessage: "Port detachment requested.",
  });
}

export async function runServerLifecycleAction(
  scope: MutationScope,
  id: string,
  action: ServerLifecycleAction,
  options: z.input<typeof lifecycleOptionsSchema> = {},
): Promise<MutationResult<null>> {
  const parsedId = parseInput(serverIdSchema, id, scope);
  if (!parsedId.ok) return parsedId.result;

  const actionConfig = {
    start: {
      actionLabel: "start this instance",
      body: { "os-start": null },
      message: "Instance start requested.",
    },
    stop: {
      actionLabel: "stop this instance",
      body: { "os-stop": null },
      message: "Instance stop requested.",
    },
    pause: {
      actionLabel: "pause this instance",
      body: { pause: null },
      message: "Instance pause requested.",
    },
    unpause: {
      actionLabel: "unpause this instance",
      body: { unpause: null },
      message: "Instance unpause requested.",
    },
    suspend: {
      actionLabel: "suspend this instance",
      body: { suspend: null },
      message: "Instance suspend requested.",
    },
    resume: {
      actionLabel: "resume this instance",
      body: { resume: null },
      message: "Instance resume requested.",
    },
    shelve: {
      actionLabel: "shelve this instance",
      body: { shelve: null },
      message: "Instance shelve requested.",
    },
    unshelve: {
      actionLabel: "unshelve this instance",
      body: { unshelve: null },
      message: "Instance unshelve requested.",
    },
    lock: {
      actionLabel: "lock this instance",
      body: { lock: null },
      message: "Instance lock requested.",
    },
    unlock: {
      actionLabel: "unlock this instance",
      body: { unlock: null },
      message: "Instance unlock requested.",
    },
    "soft-reboot": {
      actionLabel: "reboot this instance",
      body: { reboot: { type: "SOFT" } },
      message: "Graceful reboot requested.",
    },
    "hard-reboot": {
      actionLabel: "force reboot this instance",
      body: { reboot: { type: "HARD" } },
      message: "Forced reboot requested.",
    },
  } satisfies Record<
    ServerLifecycleAction,
    { actionLabel: string; body: Record<string, unknown>; message: string }
  >;
  if (typeof action !== "string" || !Object.hasOwn(actionConfig, action))
    return validationFailure(scope, "Choose a supported instance action.");
  const config = actionConfig[action];
  const parsedOptions = parseInput(lifecycleOptionsSchema, options, scope);
  if (!parsedOptions.ok) return parsedOptions.result;
  const { lockReason, expectedLockReason } = parsedOptions.value;
  if (
    (lockReason !== undefined && action !== "lock") ||
    (expectedLockReason !== undefined && action !== "unlock")
  ) {
    return validationFailure(
      scope,
      "The lock options do not match this action.",
    );
  }

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }

  const path = `/servers/${parsedId.value}`;
  let payload: unknown;
  try {
    payload = await openstackRequest({
      regionId,
      serviceType: SERVICE_TYPE,
      serviceName: SERVICE_NAME,
      apiVersion: API_VERSION,
      path,
      errorMode: "throw",
    });
  } catch (error) {
    const failure = error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "read this instance")
      : {
          code: error instanceof OpenStackConnectionError
            ? "network-error" as const
            : "service-error" as const,
          message: "Could not check the current instance state. No action was sent.",
          retryable: true,
        };
    return mutationFailure({ ...failure, requestAttempted: false }, active);
  }
  const target = lifecycleTargetSchema.safeParse(payload);
  if (!target.success) {
    return mutationFailure(
      {
        code: "invalid-response",
        message:
          "Nova did not return verifiable instance state. No action was sent.",
        retryable: true,
        requestAttempted: false,
      },
      active,
    );
  }
  const { server } = target.data;
  if (
    server.id !== parsedId.value ||
    normalizeMutationProjectId(server.tenant_id) !==
      normalizeMutationProjectId(active.projectId)
  ) {
    return mutationFailure(
      mutationErrorForStatus(403, config.actionLabel),
      active,
    );
  }
  if (!canRunServerLifecycleAction(server, action)) {
    return mutationFailure(
      {
        code: "conflict",
        message: `Cannot ${config.actionLabel} in its current state. Refresh and check its status, task, and lock.`,
        retryable: false,
      },
      active,
    );
  }
  if (
    action === "unlock" &&
    expectedLockReason !== undefined &&
    server.locked_reason !== expectedLockReason
  ) {
    return mutationFailure(
      {
        code: "conflict",
        message:
          "The lock reason changed. Review the current lock before unlocking.",
        retryable: false,
      },
      active,
    );
  }

  return executeOpenStackMutation({
    actionLabel: config.actionLabel,
    scope: active,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `${path}/action`,
    method: "POST",
    apiVersion: API_VERSION,
    body:
      action === "lock" && lockReason
        ? { lock: { locked_reason: lockReason } }
        : config.body,
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${parsedId.value}`,
      ...(action === "shelve" || action === "unshelve"
        ? ["/compute/images"]
        : []),
    ],
    successMessage: config.message,
  });
}

export async function getNovaRebuildTargetAction(
  scope: MutationScope,
  id: unknown,
) {
  return readNovaRebuildTarget(scope, id);
}

export async function rebuildServerAction(
  scope: MutationScope,
  id: string,
  input: RebuildServerInput,
): Promise<MutationResult<{ id: string }>> {
  const parsedId = parseInput(z.uuid().toLowerCase(), id, scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(rebuildServerSchema, input, scope);
  if (!parsed.ok) return parsed.result;
  const payload = parsed.value;
  const image = await checkNovaDiskImage(scope, payload.imageRef);
  if (!image.ok) return { ...image, error: { ...image.error, requestAttempted: false } };
  const target = await readNovaRebuildTarget(scope, parsedId.value);
  if (!target.ok) return { ...target, error: { ...target.error, requestAttempted: false } };
  const { bootVolume, instanceName, apiVersion } = target.data;
  if (bootVolume) {
    if (
      payload.bootVolume?.id !== bootVolume.id ||
      payload.bootVolume.confirmation !== instanceName
    ) {
      return validationFailure(
        scope,
        "Confirm the current instance name and boot volume before rebuilding.",
      );
    }
    if (payload.preserveEphemeral)
      return validationFailure(
        scope,
        "Volume-backed rebuild does not preserve ephemeral disks.",
      );
    const blocker = novaBootVolumeImageBlocker(image.data, bootVolume.size);
    if (blocker) return validationFailure(scope, blocker);
  } else if (payload.bootVolume) {
    return validationFailure(
      scope,
      "The instance's boot source changed. Review it before rebuilding.",
    );
  }

  const result = await executeOpenStackMutation({
    actionLabel: "rebuild this instance",
    scope: target.scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(parsedId.value)}/action`,
    method: "POST",
    apiVersion,
    body: {
      rebuild: {
        imageRef: payload.imageRef,
        key_name: payload.keyName,
        metadata: payload.metadata,
        preserve_ephemeral: payload.preserveEphemeral,
        user_data: encodeUserData(payload.userData),
      },
    },
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${parsedId.value}`,
      ...(bootVolume ? [`/compute/volumes/${bootVolume.id}`] : []),
    ],
    successMessage: "Instance rebuild requested.",
    transform: (responsePayload) => {
      const { server } = z
        .object({ server: z.object({ id: z.uuid().toLowerCase() }) })
        .parse(responsePayload);
      if (server.id !== parsedId.value)
        throw new Error("Nova returned a different instance");
      return server;
    },
  });
  if (!result.ok && couldBeUnconfirmedNovaWrite(result.error)) {
    return mutationFailure(
      { ...result.error, message: unconfirmedNovaRebuildMessage, retryable: false },
      target.scope,
    );
  }
  return result;
}

export async function replaceServerMetadataAction(
  scope: MutationScope,
  id: string,
  metadata: Record<string, string>,
): Promise<MutationResult<Record<string, string>>> {
  const parsedId = parseInput(resourceIdSchema, id, scope);
  if (!parsedId.ok) return parsedId.result;
  const parsedMetadata = parseInput(metadataSchema, metadata, scope);
  if (!parsedMetadata.ok) return parsedMetadata.result;

  return executeOpenStackMutation<Record<string, string>>({
    actionLabel: "update instance metadata",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(parsedId.value)}/metadata`,
    method: "PUT",
    apiVersion: API_VERSION,
    body: { metadata: parsedMetadata.value },
    invalidates: ["/compute/instances", `/compute/instances/${parsedId.value}`],
    successMessage: "Instance metadata updated.",
    transform: (responsePayload) => {
      if (
        !responsePayload ||
        typeof responsePayload !== "object" ||
        !("metadata" in responsePayload) ||
        !responsePayload.metadata ||
        typeof responsePayload.metadata !== "object"
      ) {
        throw new Error("Nova did not return the updated metadata");
      }
      return responsePayload.metadata as Record<string, string>;
    },
  });
}

export async function createKeypairAction(
  scope: MutationScope,
  input: KeypairInput,
): Promise<MutationResult<Keypair>> {
  const parsed = parseInput(keypairSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  return executeOpenStackMutation<Keypair>({
    actionLabel: parsed.value.publicKey
      ? "import this key pair"
      : "create this key pair",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: "/os-keypairs",
    method: "POST",
    apiVersion: API_VERSION,
    body: {
      keypair: {
        name: parsed.value.name,
        type: "ssh",
        public_key: parsed.value.publicKey,
      },
    },
    invalidates: ["/compute", "/compute/key-pairs", "/quotas"],
    successMessage: parsed.value.publicKey
      ? `Key pair ${parsed.value.name} imported.`
      : `Key pair ${parsed.value.name} created.`,
    transform: (responsePayload) => {
      if (
        !responsePayload ||
        typeof responsePayload !== "object" ||
        !("keypair" in responsePayload) ||
        !responsePayload.keypair ||
        typeof responsePayload.keypair !== "object"
      ) {
        throw new Error("Nova did not return the created key pair");
      }
      return responsePayload.keypair as Keypair;
    },
  });
}

export async function deleteKeypairAction(
  scope: MutationScope,
  name: string,
): Promise<MutationResult<null>> {
  const parsed = parseInput(keypairSchema.shape.name, name, scope);
  if (!parsed.ok) return parsed.result;

  return executeOpenStackMutation({
    actionLabel: "delete this key pair",
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/os-keypairs/${encodeURIComponent(parsed.value)}`,
    method: "DELETE",
    apiVersion: API_VERSION,
    invalidates: ["/compute", "/compute/key-pairs", "/quotas"],
    successMessage: `Key pair ${parsed.value} deleted.`,
    transform: (_payload, status) => {
      if (status !== 204) throw new Error("Nova did not confirm key pair deletion");
      return null;
    },
  });
}

export async function runServerResizeAction(
  scope: MutationScope,
  id: string,
  input: ResizeServerInput,
): Promise<MutationResult<null>> {
  const parsedId = parseInput(serverIdSchema, id, scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(resizeServerSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const noWrite = (error: Parameters<typeof mutationFailure>[0]) =>
    mutationFailure({ ...error, requestAttempted: false }, active);
  if (!isServiceEnabled(getServicePolicy(), SERVICE_TYPE, regionId)) {
    return noWrite({
      code: "service-unavailable", message: "Compute is unavailable in this region.", retryable: false,
    });
  }

  const path = `/servers/${parsedId.value}`;
  let payload: unknown;
  try {
    payload = await openstackRequest({
      regionId, serviceType: SERVICE_TYPE, serviceName: SERVICE_NAME, apiVersion: API_VERSION,
      path, errorMode: "throw",
    });
  } catch (error) {
    unstable_rethrow(error);
    return noWrite(error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "read the instance before resizing")
      : {
        code: error instanceof OpenStackConnectionError ? "network-error" : "service-error",
        message: "Could not check the current instance state. No resize action was sent.",
        retryable: true,
      });
  }
  const server = resizeTargetSchema.safeParse(payload).data?.server;
  if (!server) return noWrite({
    code: "invalid-response",
    message: "Nova did not return verifiable instance state. No resize action was sent.",
    retryable: true,
  });
  if (server.id !== parsedId.value ||
      normalizeMutationProjectId(server.tenant_id) !== normalizeMutationProjectId(active.projectId)) {
    return noWrite(mutationErrorForStatus(403, "resize this instance"));
  }
  const action = parsed.value;
  const eligible = action.kind === "start" ? canResizeServer(server) : canResolveServerResize(server);
  if (!eligible || server.updated !== action.reviewedUpdatedAt) {
    return noWrite({
      code: "conflict",
      message: "The instance changed since you opened this dialog. Review its current state before continuing.",
      retryable: false,
    });
  }
  const config = action.kind === "start"
    ? { label: "resize this instance", body: { resize: { flavorRef: action.flavorRef } }, status: 202, message: "Instance resize requested." }
    : action.kind === "confirm"
      ? { label: "confirm this instance resize", body: { confirmResize: null }, status: 204, message: "Resize confirmation requested." }
      : { label: "revert this instance resize", body: { revertResize: null }, status: 202, message: "Resize rollback requested." };
  const result = await executeOpenStackMutation({
    actionLabel: config.label,
    scope: active,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: path + "/action",
    method: "POST",
    apiVersion: API_VERSION,
    body: config.body,
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${parsedId.value}`,
    ],
    successMessage: config.message,
    transform: (_payload, status) => {
      if (status !== config.status) throw new Error("Nova did not acknowledge the resize action.");
      return null;
    },
  });
  if (!result.ok && couldBeUnconfirmedNovaWrite(result.error)) {
    return mutationFailure({ ...result.error, message: unconfirmedNovaResizeMessage, retryable: false }, active);
  }
  return result;
}

async function changeServerSecurityGroupAction(
  scope: MutationScope,
  id: string,
  input: ServerSecurityGroupInput,
  action: "addSecurityGroup" | "removeSecurityGroup",
): Promise<MutationResult<null>> {
  const parsedId = parseInput(resourceIdSchema, id, scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(serverSecurityGroupSchema, input, scope);
  if (!parsed.ok) return parsed.result;

  const adding = action === "addSecurityGroup";
  return executeOpenStackMutation({
    actionLabel: `${adding ? "add" : "remove"} this security group ${adding ? "to" : "from"} the instance`,
    scope,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${encodeURIComponent(parsedId.value)}/action`,
    method: "POST",
    apiVersion: API_VERSION,
    body: { [action]: { name: parsed.value.groupName } },
    invalidates: [
      "/compute/instances",
      `/compute/instances/${parsedId.value}`,
      "/networking",
      "/networking/ports",
    ],
    successMessage: `Security group ${parsed.value.groupName} ${adding ? "added" : "removed"}.`,
  });
}

export async function addServerSecurityGroupAction(
  scope: MutationScope,
  id: string,
  input: ServerSecurityGroupInput,
) {
  return changeServerSecurityGroupAction(scope, id, input, "addSecurityGroup");
}

export async function removeServerSecurityGroupAction(
  scope: MutationScope,
  id: string,
  input: ServerSecurityGroupInput,
) {
  return changeServerSecurityGroupAction(
    scope,
    id,
    input,
    "removeSecurityGroup",
  );
}

export async function migrateServerAction(
  id: string,
  payload: MigrateServerRequest = {},
  regionId?: string,
): Promise<void> {
  const body =
    Object.keys(payload).length > 0 ? { migrate: payload } : { migrate: null };
  await performInstanceAction(id, body, regionId);
}

export async function liveMigrateServerAction(
  id: string,
  payload: LiveMigrateServerRequest,
  regionId?: string,
): Promise<void> {
  await performInstanceAction(id, { "os-migrateLive": payload }, regionId);
}

export async function rescueServerAction(
  id: string,
  payload: RescueServerRequest = {},
  regionId?: string,
): Promise<string | undefined> {
  const resolvedRegion = await resolveRegionId(regionId);

  const data = await openstackRequest<{ adminPass?: string }>({
    regionId: resolvedRegion,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${id}/action`,
    method: "POST",
    apiVersion: API_VERSION,
    body: { rescue: payload },
  });

  return data?.adminPass;
}

export async function unrescueServerAction(
  id: string,
  regionId?: string,
): Promise<void> {
  await performInstanceAction(id, { unrescue: null }, regionId);
}

export async function getVncConsoleAction(
  id: string,
  type: VncConsoleType = "novnc",
  regionId?: string,
): Promise<ServerConsole> {
  const resolvedRegion = await resolveRegionId(regionId);

  const data = await openstackRequest<{ console: ServerConsole }>({
    regionId: resolvedRegion,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    path: `/servers/${id}/action`,
    method: "POST",
    apiVersion: API_VERSION,
    body: { "os-getVNCConsole": { type } },
  });

  return ensureResponse(
    data,
    `Failed to fetch ${type} console for instance ${id}`,
  ).console;
}

export async function getServerConsoleOutputAction(
  scope: MutationScope,
  serverId: unknown,
  length: unknown,
): Promise<MutationResult<string>> {
  const parsedId = serverIdSchema.safeParse(serverId);
  const parsedLength = consoleOutputLengthSchema.safeParse(length);
  if (!parsedId.success || !parsedLength.success) {
    return validationFailure(scope, "Invalid system log request.");
  }

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), SERVICE_TYPE, regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }

  const request = {
    regionId,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    apiVersion: API_VERSION,
    errorMode: "throw" as const,
  };
  const path = `/servers/${parsedId.data}`;
  try {
    const { server } = consoleOutputTargetSchema.parse(
      await openstackRequest({ ...request, path }),
    );
    if (
      server.id !== parsedId.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(404, "read the system log"),
        active,
      );
    }

    const { output } = consoleOutputResponseSchema.parse(
      await openstackRequest({
        ...request,
        path: `${path}/action`,
        method: "POST",
        maxResponseBytes: MAX_NOVA_CONSOLE_RESPONSE_MIB * 1024 * 1024,
        body: {
          "os-getConsoleOutput":
            parsedLength.data === null ? {} : { length: parsedLength.data },
        },
      }),
    );
    return mutationSuccess({
      data: output,
      message: "System log loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackResponseTooLargeError) {
      return validationFailure(
        active,
        `The log response exceeded ${MAX_NOVA_CONSOLE_RESPONSE_MIB} MiB. Request fewer lines.`,
      );
    }
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read the system log")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not read the system log.",
            retryable: true,
          },
      active,
    );
  }
}
