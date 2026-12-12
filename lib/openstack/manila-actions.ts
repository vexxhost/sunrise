"use server";

import { z } from "zod";

import { guardMutationContext } from "@/lib/mutation-context";
import { compareMicroversions } from "@/lib/openstack/capabilities";
import {
  manilaDetailApiVersion,
  manilaRecycleBinSupport,
  manilaShareLocksSupport,
} from "@/lib/openstack/capabilities-server";
import {
  canLockShareDeletion,
  canRecycleShare,
  canRestoreShare,
} from "@/lib/openstack/manila-lifecycle";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  assertShareNetworkPlacement,
  getSecurityService,
  getShare,
  getShareDeletionLock,
  getShareNetwork,
  getShareNetworkSubnet,
  getShareSnapshot,
  getUserMessage,
  listShares,
  MANILA_SERVICE,
  normalizeSecurityService,
} from "@/lib/openstack/manila-server";
import {
  MANILA_BASELINE_MICROVERSION,
  MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION,
  manilaMicroversion,
} from "@/lib/openstack/manila-microversions";
import type {
  ManilaSecurityServiceCompatibilityCheck,
  ManilaShare,
  ManilaShareAccessRule,
  ManilaShareNetwork,
  ManilaShareNetworkSubnet,
  ManilaShareSnapshot,
  ManilaSecurityService,
} from "@/types/openstack";

const MANILA_REQUEST_VERSION = manilaMicroversion(MANILA_BASELINE_MICROVERSION);

const resourceIdSchema = z.string().trim().min(1).max(255);
const optionalText = z.string().trim().max(255).optional();
const metadataSchema = z
  .record(z.string().trim().min(1).max(255), z.string().max(255))
  .refine((value) => Object.keys(value).length <= 64, {
    message: "Use no more than 64 metadata entries.",
  })
  .default({});
const createShareSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: optionalText,
  size: z.coerce.number().int().min(1).max(1_048_576),
  protocol: z.enum(["NFS", "CIFS", "GLUSTERFS", "HDFS", "CEPHFS", "MAPRFS"]),
  shareType: optionalText,
  shareNetworkId: optionalText,
  availabilityZone: optionalText,
  isPublic: z.boolean().default(false),
  metadata: metadataSchema,
});
const updateShareSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).default(""),
  isPublic: z.boolean().default(false),
  metadata: metadataSchema,
});
const resizeShareSchema = z.object({
  newSize: z.coerce.number().int().min(1).max(1_048_576),
});
const grantAccessSchema = z.object({
  accessType: z.enum(["ip", "cert", "user", "cephx"]),
  accessTo: z.string().trim().min(1).max(255),
  accessLevel: z.enum(["rw", "ro"]),
});
const createShareSnapshotSchema = z.object({
  shareId: resourceIdSchema,
  name: z.string().trim().min(1).max(255),
  description: optionalText,
});
const updateShareSnapshotSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).default(""),
});
const createShareNetworkSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(255).default(""),
    neutronNetworkId: optionalText,
    neutronSubnetId: optionalText,
    availabilityZone: optionalText,
  })
  .refine(
    (value) =>
      Boolean(value.neutronNetworkId) === Boolean(value.neutronSubnetId),
    {
      message: "Select both a Neutron network and one of its subnets.",
      path: ["neutronSubnetId"],
    },
  );
const updateShareNetworkSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).default(""),
});
const createShareNetworkSubnetSchema = z.object({
  neutronNetworkId: z.string().trim().min(1).max(255),
  neutronSubnetId: z.string().trim().min(1).max(255),
  availabilityZone: optionalText,
});
const securityServiceTypeSchema = z.enum([
  "ldap",
  "kerberos",
  "active_directory",
]);
const createSecurityServiceSchema = z.object({
  type: securityServiceTypeSchema,
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).default(""),
  dnsIp: optionalText,
  user: optionalText,
  password: z.string().max(1024).optional(),
  domain: optionalText,
  ou: optionalText,
  server: optionalText,
});
const updateSecurityServiceSchema = createSecurityServiceSchema.omit({
  type: true,
});

export type CreateShareInput = z.input<typeof createShareSchema>;
export type UpdateShareInput = z.input<typeof updateShareSchema>;
export type ResizeShareInput = z.input<typeof resizeShareSchema>;
export type GrantShareAccessInput = z.input<typeof grantAccessSchema>;
export type CreateShareSnapshotInput = z.input<
  typeof createShareSnapshotSchema
>;
export type UpdateShareSnapshotInput = z.input<
  typeof updateShareSnapshotSchema
>;
export type CreateShareNetworkInput = z.input<typeof createShareNetworkSchema>;
export type UpdateShareNetworkInput = z.input<typeof updateShareNetworkSchema>;
export type CreateShareNetworkSubnetInput = z.input<
  typeof createShareNetworkSubnetSchema
>;
export type CreateSecurityServiceInput = z.input<
  typeof createSecurityServiceSchema
>;
export type UpdateSecurityServiceInput = z.input<
  typeof updateSecurityServiceSchema
>;

function validationFailure(scope: MutationScope, message: string) {
  return mutationFailure(
    { code: "validation-failed", message, retryable: false },
    scope,
  );
}

function parseInput<T>(
  schema: z.ZodType<T>,
  value: unknown,
  scope: MutationScope,
) {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? ({ ok: true, value: parsed.data } as const)
    : ({
        ok: false,
        result: validationFailure(
          scope,
          parsed.error.issues[0]?.message ?? "Review the values and try again.",
        ),
      } as const);
}

async function activeMutationScope(scope: MutationScope) {
  return guardMutationContext(scope);
}

function projectPath(projectId: string, suffix: string) {
  return `/${encodeURIComponent(projectId)}/${suffix}`;
}

function shareFromPayload(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("share" in payload)) {
    throw new Error("Manila did not return the share");
  }
  return (payload as { share: ManilaShare }).share;
}

function metadataFromPayload(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("metadata" in payload)) {
    throw new Error("Manila did not return share metadata");
  }
  const metadata = (payload as { metadata: unknown }).metadata;
  if (
    !metadata ||
    Array.isArray(metadata) ||
    typeof metadata !== "object" ||
    Object.entries(metadata).some(
      ([key, value]) => !key || typeof value !== "string",
    )
  ) {
    throw new Error("Manila returned invalid share metadata");
  }
  return metadata as Record<string, string>;
}

function metadataMatches(
  left: Record<string, string> | undefined,
  right: Record<string, string>,
) {
  const leftEntries = Object.entries(left ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const rightEntries = Object.entries(right).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

function shareSnapshotFromPayload(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("snapshot" in payload)) {
    throw new Error("Manila did not return the share snapshot");
  }
  return (payload as { snapshot: ManilaShareSnapshot }).snapshot;
}

function shareNetworkFromPayload(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("share_network" in payload)
  ) {
    throw new Error("Manila did not return the share network");
  }
  return (payload as { share_network: ManilaShareNetwork }).share_network;
}

function shareNetworkSubnetFromPayload(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("share_network_subnet" in payload)
  ) {
    throw new Error("Manila did not return the share network subnet");
  }
  return (payload as { share_network_subnet: ManilaShareNetworkSubnet })
    .share_network_subnet;
}

function securityServiceFromPayload(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("security_service" in payload)
  ) {
    throw new Error("Manila did not return the security service");
  }
  return normalizeSecurityService(
    (
      payload as {
        security_service: Parameters<typeof normalizeSecurityService>[0];
      }
    ).security_service,
  );
}

function securityServiceCompatibilityFromPayload(
  payload: unknown,
): ManilaSecurityServiceCompatibilityCheck {
  if (!payload || typeof payload !== "object") {
    throw new Error("Manila did not return a compatibility result");
  }
  const record = payload as Record<string, unknown>;
  if (record.compatible !== null && typeof record.compatible !== "boolean") {
    throw new Error("Manila returned an invalid compatibility result");
  }

  const requestedOperation =
    record.requested_operation && typeof record.requested_operation === "object"
      ? (record.requested_operation as Record<string, unknown>)
      : undefined;
  const operation = requestedOperation?.operation;
  if (
    operation !== undefined &&
    operation !== "add_security_service" &&
    operation !== "update_security_service"
  ) {
    throw new Error("Manila returned an invalid compatibility operation");
  }

  return {
    compatible: record.compatible as boolean | null,
    ...(requestedOperation
      ? {
          requested_operation: {
            ...(operation ? { operation } : {}),
            current_security_service:
              typeof requestedOperation.current_security_service === "string"
                ? requestedOperation.current_security_service
                : null,
            new_security_service:
              typeof requestedOperation.new_security_service === "string"
                ? requestedOperation.new_security_service
                : null,
          },
        }
      : {}),
  };
}

function resourcePreflightFailure(
  error: unknown,
  scope: MutationScope,
  resourceLabel: string,
) {
  const record =
    error && typeof error === "object"
      ? (error as { name?: unknown; status?: unknown })
      : undefined;
  if (
    record?.name === "OpenStackRequestError" &&
    typeof record.status === "number"
  ) {
    return mutationFailure(
      mutationErrorForStatus(record.status, `read this ${resourceLabel}`),
      scope,
    );
  }
  if (record?.name === "OpenStackConnectionError") {
    return mutationFailure(
      {
        code: "network-error",
        message: "Manila could not be reached. Try again shortly.",
        retryable: true,
      },
      scope,
    );
  }
  return mutationFailure(
    {
      code: "service-error",
      message: `The ${resourceLabel} could not be read before applying this change. Try again shortly.`,
      retryable: true,
    },
    scope,
  );
}

async function readMutationResource<T>(
  read: () => Promise<T>,
  scope: MutationScope,
  resourceLabel: string,
) {
  try {
    return { ok: true, value: await read() } as const;
  } catch (error) {
    return {
      ok: false,
      result: resourcePreflightFailure(error, scope, resourceLabel),
    } as const;
  }
}

export async function createShareAction(
  scope: MutationScope,
  input: CreateShareInput,
): Promise<MutationResult<{ shareId: string }>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsed = parseInput(createShareSchema, input, guarded.context.scope);
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;

  return executeOpenStackMutation({
    actionLabel: "create a share",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(guarded.context.scope.projectId, "shares"),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: {
      share: {
        name: value.name,
        description: value.description || undefined,
        size: value.size,
        share_proto: value.protocol,
        share_type: value.shareType || undefined,
        share_network_id: value.shareNetworkId || undefined,
        availability_zone: value.availabilityZone || undefined,
        is_public: value.isPublic,
        metadata: value.metadata,
      },
    },
    invalidates: ["/shared-file-systems", "/shared-file-systems/shares"],
    successMessage: `Share ${value.name} is being created.`,
    transform: (payload) => {
      const share = shareFromPayload(payload);
      if (
        share?.project_id &&
        normalizeMutationProjectId(share.project_id) !==
          normalizeMutationProjectId(guarded.context.scope.projectId)
      ) {
        throw new Error("Manila returned a share owned by another project");
      }
      return { shareId: z.uuid().toLowerCase().parse(share?.id) };
    },
  });
}

export async function createShareNetworkAction(
  scope: MutationScope,
  input: CreateShareNetworkInput,
): Promise<MutationResult<ManilaShareNetwork>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsed = parseInput(
    createShareNetworkSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;

  if (value.neutronNetworkId && value.neutronSubnetId) {
    const placement = await readMutationResource(
      () =>
        assertShareNetworkPlacement(
          value.neutronNetworkId!,
          value.neutronSubnetId!,
        ),
      guarded.context.scope,
      "network placement",
    );
    if (!placement.ok) return placement.result;
  }

  return executeOpenStackMutation<ManilaShareNetwork>({
    actionLabel: "create a share network",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(guarded.context.scope.projectId, "share-networks"),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: {
      share_network: {
        name: value.name,
        description: value.description || undefined,
        neutron_net_id: value.neutronNetworkId || undefined,
        neutron_subnet_id: value.neutronSubnetId || undefined,
        availability_zone: value.availabilityZone || undefined,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/share-networks",
    ],
    successMessage: `Share network ${value.name} is being created.`,
    transform: shareNetworkFromPayload,
  });
}

export async function updateShareNetworkAction(
  scope: MutationScope,
  shareNetworkId: string,
  input: UpdateShareNetworkInput,
): Promise<MutationResult<ManilaShareNetwork>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    shareNetworkId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(
    updateShareNetworkSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const existing = await readMutationResource(
    () => getShareNetwork(parsedId.value),
    guarded.context.scope,
    "share network",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<ManilaShareNetwork>({
    actionLabel: "edit this share network",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `share-networks/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "PUT",
    ...MANILA_REQUEST_VERSION,
    body: {
      share_network: {
        name: parsed.value.name,
        description: parsed.value.description,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/share-networks",
      `/shared-file-systems/share-networks/${parsedId.value}`,
    ],
    successMessage: "Share network details updated.",
    transform: shareNetworkFromPayload,
  });
}

export async function deleteShareNetworkAction(
  scope: MutationScope,
  shareNetworkId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    shareNetworkId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const existing = await readMutationResource(
    () => getShareNetwork(parsedId.value),
    guarded.context.scope,
    "share network",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<null>({
    actionLabel: "delete this share network",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `share-networks/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/share-networks",
      `/shared-file-systems/share-networks/${parsedId.value}`,
    ],
    successMessage: "Share network deletion requested.",
  });
}

export async function deleteUserMessageAction(
  scope: MutationScope,
  messageId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    messageId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const existing = await readMutationResource(
    () => getUserMessage(parsedId.value),
    guarded.context.scope,
    "user message",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<null>({
    actionLabel: "delete this user message",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `messages/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    invalidates: [
      "/shared-file-systems/user-messages",
      `/shared-file-systems/user-messages/${parsedId.value}`,
    ],
    successMessage: "User message deleted.",
  });
}

export async function createShareNetworkSubnetAction(
  scope: MutationScope,
  shareNetworkId: string,
  input: CreateShareNetworkSubnetInput,
): Promise<MutationResult<ManilaShareNetworkSubnet>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    shareNetworkId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(
    createShareNetworkSubnetSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const parent = await readMutationResource(
    async () => {
      const apiVersion = await manilaDetailApiVersion(
        guarded.context.scope.regionId,
      );
      return {
        apiVersion,
        network: await getShareNetwork(parsedId.value, apiVersion),
      };
    },
    guarded.context.scope,
    "share network",
  );
  if (!parent.ok) return parent.result;
  const networkStatus = parent.value.network.status?.toLowerCase();
  if (networkStatus === "network_change") {
    return validationFailure(
      guarded.context.scope,
      "A network allocation change is already in progress.",
    );
  }
  if (networkStatus === "error") {
    return validationFailure(
      guarded.context.scope,
      "This share network is in an error state. Resolve it before adding network allocations.",
    );
  }
  if (
    networkStatus === "active" &&
    (compareMicroversions(parent.value.apiVersion, "2.70") < 0 ||
      parent.value.network.network_allocation_update_support !== true)
  ) {
    return validationFailure(
      guarded.context.scope,
      "This share network is in use and its backend does not support adding network allocations.",
    );
  }
  const placement = await readMutationResource(
    () =>
      assertShareNetworkPlacement(
        parsed.value.neutronNetworkId,
        parsed.value.neutronSubnetId,
      ),
    guarded.context.scope,
    "network placement",
  );
  if (!placement.ok) return placement.result;

  return executeOpenStackMutation<ManilaShareNetworkSubnet>({
    actionLabel: "add a subnet to this share network",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `share-networks/${encodeURIComponent(parsedId.value)}/subnets`,
    ),
    method: "POST",
    ...manilaMicroversion(parent.value.apiVersion),
    body: {
      "share-network-subnet": {
        neutron_net_id: parsed.value.neutronNetworkId,
        neutron_subnet_id: parsed.value.neutronSubnetId,
        availability_zone: parsed.value.availabilityZone || undefined,
      },
    },
    invalidates: [
      "/shared-file-systems/share-networks",
      `/shared-file-systems/share-networks/${parsedId.value}`,
    ],
    successMessage: "Share network subnet creation requested.",
    transform: shareNetworkSubnetFromPayload,
  });
}

export async function deleteShareNetworkSubnetAction(
  scope: MutationScope,
  shareNetworkId: string,
  subnetId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedNetworkId = parseInput(
    resourceIdSchema,
    shareNetworkId,
    guarded.context.scope,
  );
  if (!parsedNetworkId.ok) return parsedNetworkId.result;
  const parsedSubnetId = parseInput(
    resourceIdSchema,
    subnetId,
    guarded.context.scope,
  );
  if (!parsedSubnetId.ok) return parsedSubnetId.result;
  const existing = await readMutationResource(
    () => getShareNetworkSubnet(parsedNetworkId.value, parsedSubnetId.value),
    guarded.context.scope,
    "share network subnet",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<null>({
    actionLabel: "delete this share network subnet",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `share-networks/${encodeURIComponent(parsedNetworkId.value)}/subnets/${encodeURIComponent(parsedSubnetId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    invalidates: [
      "/shared-file-systems/share-networks",
      `/shared-file-systems/share-networks/${parsedNetworkId.value}`,
    ],
    successMessage: "Share network subnet deletion requested.",
  });
}

export async function createSecurityServiceAction(
  scope: MutationScope,
  input: CreateSecurityServiceInput,
): Promise<MutationResult<ManilaSecurityService>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsed = parseInput(
    createSecurityServiceSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const value = parsed.value;

  return executeOpenStackMutation<ManilaSecurityService>({
    actionLabel: "create a security service",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(guarded.context.scope.projectId, "security-services"),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: {
      security_service: {
        type: value.type,
        name: value.name,
        description: value.description || undefined,
        dns_ip: value.dnsIp || undefined,
        user: value.user || undefined,
        password: value.password || undefined,
        domain: value.domain || undefined,
        ou: value.ou || undefined,
        server: value.server || undefined,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/security-services",
    ],
    successMessage: `Security service ${value.name} created.`,
    transform: securityServiceFromPayload,
  });
}

export async function updateSecurityServiceAction(
  scope: MutationScope,
  securityServiceId: string,
  input: UpdateSecurityServiceInput,
): Promise<MutationResult<ManilaSecurityService>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    securityServiceId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(
    updateSecurityServiceSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const existing = await readMutationResource(
    () => getSecurityService(parsedId.value),
    guarded.context.scope,
    "security service",
  );
  if (!existing.ok) return existing.result;
  const value = parsed.value;
  const active = existing.value.status?.toLowerCase() === "active";

  return executeOpenStackMutation<ManilaSecurityService>({
    actionLabel: "edit this security service",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `security-services/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "PUT",
    ...MANILA_REQUEST_VERSION,
    body: {
      security_service: {
        name: value.name,
        description: value.description,
        ...(active
          ? {}
          : {
              dns_ip: value.dnsIp || null,
              user: value.user || null,
              password: value.password || undefined,
              domain: value.domain || null,
              ou: value.ou || null,
              server: value.server || null,
            }),
      },
    },
    invalidates: [
      "/shared-file-systems/security-services",
      `/shared-file-systems/security-services/${parsedId.value}`,
    ],
    successMessage: "Security service details updated.",
    transform: securityServiceFromPayload,
  });
}

export async function deleteSecurityServiceAction(
  scope: MutationScope,
  securityServiceId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    securityServiceId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const existing = await readMutationResource(
    () => getSecurityService(parsedId.value),
    guarded.context.scope,
    "security service",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<null>({
    actionLabel: "delete this security service",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `security-services/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/security-services",
      `/shared-file-systems/security-services/${parsedId.value}`,
    ],
    successMessage: "Security service deleted.",
  });
}

async function shareNetworkSecurityServiceResources(
  scope: MutationScope,
  shareNetworkId: string,
  securityServiceId: string,
) {
  const parsedNetworkId = parseInput(resourceIdSchema, shareNetworkId, scope);
  if (!parsedNetworkId.ok) {
    return { ok: false, result: parsedNetworkId.result } as const;
  }
  const parsedServiceId = parseInput(
    resourceIdSchema,
    securityServiceId,
    scope,
  );
  if (!parsedServiceId.ok) {
    return { ok: false, result: parsedServiceId.result } as const;
  }
  const resources = await readMutationResource(
    async () => {
      const apiVersion = await manilaDetailApiVersion(scope.regionId);
      const [network, service] = await Promise.all([
        getShareNetwork(parsedNetworkId.value, apiVersion),
        getSecurityService(parsedServiceId.value),
      ]);
      return { apiVersion, network, service };
    },
    scope,
    "share network and security service",
  );
  if (!resources.ok) return resources;

  const status = resources.value.network.status?.toLowerCase();
  if (status === "network_change") {
    return {
      ok: false,
      result: validationFailure(
        scope,
        "A share network security-service change is already in progress.",
      ),
    } as const;
  }
  if (status === "error") {
    return {
      ok: false,
      result: validationFailure(
        scope,
        "This share network is in an error state. Resolve it before changing security services.",
      ),
    } as const;
  }

  return {
    ok: true,
    value: {
      ...resources.value,
      networkId: parsedNetworkId.value,
      serviceId: parsedServiceId.value,
    },
  } as const;
}

async function checkShareNetworkSecurityServiceCompatibility(
  scope: MutationScope,
  networkId: string,
  serviceId: string,
  apiVersion: string,
  resetOperation: boolean,
) {
  return executeOpenStackMutation<ManilaSecurityServiceCompatibilityCheck>({
    actionLabel: "check security-service compatibility",
    scope,
    ...MANILA_SERVICE,
    path: projectPath(
      scope.projectId,
      `share-networks/${encodeURIComponent(networkId)}/action`,
    ),
    method: "POST",
    ...manilaMicroversion(apiVersion),
    body: {
      add_security_service_check: {
        security_service_id: serviceId,
        reset_operation: resetOperation,
      },
    },
    successMessage: "Security-service compatibility checked.",
    transform: securityServiceCompatibilityFromPayload,
  });
}

export async function checkShareNetworkSecurityServiceAttachAction(
  scope: MutationScope,
  shareNetworkId: string,
  securityServiceId: string,
  resetOperation = false,
): Promise<MutationResult<ManilaSecurityServiceCompatibilityCheck>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const resources = await shareNetworkSecurityServiceResources(
    guarded.context.scope,
    shareNetworkId,
    securityServiceId,
  );
  if (!resources.ok) return resources.result;
  if (
    compareMicroversions(
      resources.value.apiVersion,
      MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION,
    ) < 0
  ) {
    return validationFailure(
      guarded.context.scope,
      `Compatibility checks require Shared File Systems API ${MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION} or newer.`,
    );
  }
  if (resources.value.network.security_service_update_support === false) {
    return validationFailure(
      guarded.context.scope,
      "This share network is in use and at least one share server does not support security-service updates.",
    );
  }

  return checkShareNetworkSecurityServiceCompatibility(
    guarded.context.scope,
    resources.value.networkId,
    resources.value.serviceId,
    resources.value.apiVersion,
    resetOperation,
  );
}

async function applyShareNetworkSecurityServiceChange(
  scope: MutationScope,
  networkId: string,
  serviceId: string,
  apiVersion: string,
  operation: "add_security_service" | "remove_security_service",
) {
  return executeOpenStackMutation<null>({
    actionLabel:
      operation === "add_security_service"
        ? "attach this security service"
        : "detach this security service",
    scope,
    ...MANILA_SERVICE,
    path: projectPath(
      scope.projectId,
      `share-networks/${encodeURIComponent(networkId)}/action`,
    ),
    method: "POST",
    ...manilaMicroversion(apiVersion),
    body: {
      [operation]: { security_service_id: serviceId },
    },
    invalidates: [
      "/shared-file-systems/security-services",
      `/shared-file-systems/share-networks/${networkId}`,
    ],
    successMessage:
      operation === "add_security_service"
        ? "Security service attached."
        : "Security service detached.",
  });
}

export async function attachShareNetworkSecurityServiceAction(
  scope: MutationScope,
  shareNetworkId: string,
  securityServiceId: string,
) {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const resources = await shareNetworkSecurityServiceResources(
    guarded.context.scope,
    shareNetworkId,
    securityServiceId,
  );
  if (!resources.ok) return resources.result;

  if (
    compareMicroversions(
      resources.value.apiVersion,
      MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION,
    ) >= 0
  ) {
    if (resources.value.network.security_service_update_support === false) {
      return validationFailure(
        guarded.context.scope,
        "This share network is in use and at least one share server does not support security-service updates.",
      );
    }
    const compatibility = await checkShareNetworkSecurityServiceCompatibility(
      guarded.context.scope,
      resources.value.networkId,
      resources.value.serviceId,
      resources.value.apiVersion,
      false,
    );
    if (!compatibility.ok) return compatibility;
    if (compatibility.data.compatible === null) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "Manila is still checking this security service. Try again shortly.",
          retryable: true,
        },
        guarded.context.scope,
      );
    }
    if (!compatibility.data.compatible) {
      return validationFailure(
        guarded.context.scope,
        "This security service is not compatible with every share server on the network.",
      );
    }
  }

  return applyShareNetworkSecurityServiceChange(
    guarded.context.scope,
    resources.value.networkId,
    resources.value.serviceId,
    resources.value.apiVersion,
    "add_security_service",
  );
}

export async function detachShareNetworkSecurityServiceAction(
  scope: MutationScope,
  shareNetworkId: string,
  securityServiceId: string,
) {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const resources = await shareNetworkSecurityServiceResources(
    guarded.context.scope,
    shareNetworkId,
    securityServiceId,
  );
  if (!resources.ok) return resources.result;
  const shares = await readMutationResource(
    () => listShares(),
    guarded.context.scope,
    "shares",
  );
  if (!shares.ok) return shares.result;
  if (
    shares.value.some(
      (share) => share.share_network_id === resources.value.networkId,
    )
  ) {
    return validationFailure(
      guarded.context.scope,
      "Security services can be detached only after every share using this network has been deleted.",
    );
  }

  return applyShareNetworkSecurityServiceChange(
    guarded.context.scope,
    resources.value.networkId,
    resources.value.serviceId,
    resources.value.apiVersion,
    "remove_security_service",
  );
}

export async function updateShareAction(
  scope: MutationScope,
  shareId: string,
  input: UpdateShareInput,
): Promise<MutationResult<ManilaShare>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(resourceIdSchema, shareId, guarded.context.scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(updateShareSchema, input, guarded.context.scope);
  if (!parsed.ok) return parsed.result;
  const existing = await readMutationResource(
    () => getShare(parsedId.value),
    guarded.context.scope,
    "share",
  );
  if (!existing.ok) return existing.result;

  const detailsResult = await executeOpenStackMutation<ManilaShare>({
    actionLabel: "edit this share",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `shares/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "PUT",
    ...MANILA_REQUEST_VERSION,
    body: {
      share: {
        display_name: parsed.value.name,
        display_description: parsed.value.description,
        is_public: parsed.value.isPublic,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/shares",
      `/shared-file-systems/shares/${parsedId.value}`,
    ],
    successMessage: "Share details updated.",
    transform: shareFromPayload,
  });
  if (
    !detailsResult.ok ||
    metadataMatches(existing.value.metadata, parsed.value.metadata)
  ) {
    return detailsResult;
  }

  const metadataResult = await executeOpenStackMutation<Record<string, string>>(
    {
      actionLabel: "replace this share's metadata",
      scope: guarded.context.scope,
      ...MANILA_SERVICE,
      path: projectPath(
        guarded.context.scope.projectId,
        `shares/${encodeURIComponent(parsedId.value)}/metadata`,
      ),
      method: "PUT",
      ...MANILA_REQUEST_VERSION,
      body: { metadata: parsed.value.metadata },
      invalidates: [
        "/shared-file-systems/shares",
        `/shared-file-systems/shares/${parsedId.value}`,
      ],
      successMessage: "Share metadata updated.",
      transform: metadataFromPayload,
    },
  );
  if (!metadataResult.ok) {
    return mutationSuccess({
      data: detailsResult.data,
      message: "Share details updated, but metadata could not be updated.",
      scope: guarded.context.scope,
      issues: [{ message: metadataResult.error.message, resource: "metadata" }],
    });
  }

  return mutationSuccess({
    data: { ...detailsResult.data, metadata: metadataResult.data },
    message: "Share details and metadata updated.",
    scope: guarded.context.scope,
  });
}

export async function resizeShareAction(
  scope: MutationScope,
  shareId: string,
  input: ResizeShareInput,
): Promise<MutationResult<{ size: number; direction: "extend" | "shrink" }>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(resourceIdSchema, shareId, guarded.context.scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(resizeShareSchema, input, guarded.context.scope);
  if (!parsed.ok) return parsed.result;

  const existing = await readMutationResource(
    () => getShare(parsedId.value),
    guarded.context.scope,
    "share",
  );
  if (!existing.ok) return existing.result;
  const share = existing.value;
  if (parsed.value.newSize === share.size) {
    return validationFailure(
      guarded.context.scope,
      "Choose a size different from the current share size.",
    );
  }
  const operation = parsed.value.newSize > share.size ? "extend" : "shrink";

  return executeOpenStackMutation({
    actionLabel: `${operation} this share`,
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `shares/${encodeURIComponent(parsedId.value)}/action`,
    ),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: { [operation]: { new_size: parsed.value.newSize } },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/shares",
      `/shared-file-systems/shares/${parsedId.value}`,
    ],
    successMessage: `Share resize to ${parsed.value.newSize} GiB requested.`,
    transform: () => ({ size: parsed.value.newSize, direction: operation }),
  });
}

export async function deleteShareAction(
  scope: MutationScope,
  shareId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(resourceIdSchema, shareId, guarded.context.scope);
  if (!parsedId.ok) return parsedId.result;
  const existing = await readMutationResource(
    () => getShare(parsedId.value),
    guarded.context.scope,
    "share",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation({
    actionLabel: "delete this share",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `shares/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    removedResource: { kind: "share", id: parsedId.value },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/shares",
      `/shared-file-systems/shares/${parsedId.value}`,
    ],
    successMessage: "Share deletion requested.",
  });
}

async function changeShareRecycleState(
  expectedScope: MutationScope,
  shareId: string,
  operation: "soft_delete" | "restore",
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(expectedScope);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded.context;
  if (!scope.regionId) return validationFailure(scope, "Select a region first.");
  const id = parseInput(z.uuid().toLowerCase(), shareId, scope);
  if (!id.ok) return id.result;
  const support = await manilaRecycleBinSupport(scope.regionId);
  if (support.status !== "supported" || !support.requestedMicroversion) {
    return mutationFailure(
      { code: "service-unavailable", message: support.message, retryable: false },
      scope,
    );
  }
  const apiVersion = support.requestedMicroversion;
  const existing = await readMutationResource(
    () => getShare(id.value, { includeRecycled: true, apiVersion }),
    scope,
    "share",
  );
  if (!existing.ok) return existing.result;
  const share = existing.value;
  if (
    share.id !== id.value ||
    !share.project_id ||
    normalizeMutationProjectId(share.project_id) !==
      normalizeMutationProjectId(scope.projectId)
  ) {
    return mutationFailure(
      mutationErrorForStatus(404, "read this share"),
      scope,
    );
  }
  const restoring = operation === "restore";
  if (restoring ? !canRestoreShare(share) : !canRecycleShare(share)) {
    return validationFailure(
      scope,
      restoring
        ? "This share is no longer in the recycle bin or deletion has already started."
        : "Only active-list shares in Available, Error, or Inactive status without replicas can be moved to the recycle bin.",
    );
  }

  return executeOpenStackMutation({
    actionLabel: restoring
      ? "restore this share"
      : "move this share to the recycle bin",
    scope,
    ...MANILA_SERVICE,
    path: projectPath(scope.projectId, `shares/${id.value}/action`),
    method: "POST",
    ...manilaMicroversion(apiVersion),
    body: { [operation]: null },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/shares",
      "/shared-file-systems/shares/recycle-bin",
      `/shared-file-systems/shares/${id.value}`,
    ],
    successMessage: restoring
      ? "Share restored."
      : "Share moved to the recycle bin.",
  });
}

export async function recycleShareAction(scope: MutationScope, shareId: string) {
  return changeShareRecycleState(scope, shareId, "soft_delete");
}

export async function restoreShareAction(scope: MutationScope, shareId: string) {
  return changeShareRecycleState(scope, shareId, "restore");
}

async function changeShareDeletionLock(
  expectedScope: MutationScope,
  shareId: string,
  change: { kind: "add"; reason: string } | { kind: "remove"; lockId: string },
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(expectedScope);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded.context;
  if (!scope.regionId) return validationFailure(scope, "Select a region first.");
  const id = parseInput(z.uuid().toLowerCase(), shareId, scope);
  if (!id.ok) return id.result;
  const input =
    change.kind === "add"
      ? parseInput(z.string().trim().max(1023), change.reason, scope)
      : parseInput(z.uuid().toLowerCase(), change.lockId, scope);
  if (!input.ok) return input.result;

  const support = await manilaShareLocksSupport(scope.regionId);
  const apiVersion = support.requestedMicroversion;
  if (support.status !== "supported" || !apiVersion) {
    return mutationFailure(
      { code: "service-unavailable", message: support.message, retryable: false },
      scope,
    );
  }
  const existing = await readMutationResource(
    () => getShare(id.value, { includeRecycled: true, apiVersion }),
    scope,
    "share",
  );
  if (!existing.ok) return existing.result;
  if (
    !existing.value.project_id ||
    normalizeMutationProjectId(existing.value.project_id) !==
      normalizeMutationProjectId(scope.projectId)
  ) {
    return mutationFailure(mutationErrorForStatus(404, "read this share"), scope);
  }

  if (change.kind === "remove") {
    const lock = await readMutationResource(
      () => getShareDeletionLock(id.value, input.value, apiVersion),
      scope,
      "deletion lock",
    );
    if (!lock.ok) return lock.result;
  } else if (!canLockShareDeletion(existing.value)) {
    return validationFailure(
      scope,
      "A deletion lock cannot be added in this share state.",
    );
  }

  const adding = change.kind === "add";
  return executeOpenStackMutation({
    actionLabel: adding ? "add this deletion lock" : "remove this deletion lock",
    scope,
    ...MANILA_SERVICE,
    ...manilaMicroversion(apiVersion),
    path: projectPath(
      scope.projectId,
      adding ? "resource-locks" : `resource-locks/${input.value}`,
    ),
    method: adding ? "POST" : "DELETE",
    body: adding
      ? {
          resource_lock: {
            resource_type: "share",
            resource_id: id.value,
            resource_action: "delete",
            lock_reason: input.value || undefined,
          },
        }
      : undefined,
    invalidates: [
      "/shared-file-systems/shares",
      `/shared-file-systems/shares/${id.value}`,
    ],
    successMessage: adding ? "Deletion lock added." : "Deletion lock removed.",
    transform: () => null,
  });
}

export async function addShareDeletionLockAction(
  scope: MutationScope,
  shareId: string,
  reason: string,
) {
  return changeShareDeletionLock(scope, shareId, { kind: "add", reason });
}

export async function removeShareDeletionLockAction(
  scope: MutationScope,
  shareId: string,
  lockId: string,
) {
  return changeShareDeletionLock(scope, shareId, { kind: "remove", lockId });
}

export async function grantShareAccessAction(
  scope: MutationScope,
  shareId: string,
  input: GrantShareAccessInput,
): Promise<MutationResult<ManilaShareAccessRule>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(resourceIdSchema, shareId, guarded.context.scope);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(grantAccessSchema, input, guarded.context.scope);
  if (!parsed.ok) return parsed.result;
  const existing = await readMutationResource(
    () => getShare(parsedId.value),
    guarded.context.scope,
    "share",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<ManilaShareAccessRule>({
    actionLabel: "grant access to this share",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `shares/${encodeURIComponent(parsedId.value)}/action`,
    ),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: {
      allow_access: {
        access_type: parsed.value.accessType,
        access_to: parsed.value.accessTo,
        access_level: parsed.value.accessLevel,
      },
    },
    invalidates: [`/shared-file-systems/shares/${parsedId.value}`],
    successMessage: "Share access is being granted.",
    transform: (payload) => {
      if (!payload || typeof payload !== "object" || !("access" in payload)) {
        throw new Error("Manila did not return the access rule");
      }
      return (payload as { access: ManilaShareAccessRule }).access;
    },
  });
}

export async function revokeShareAccessAction(
  scope: MutationScope,
  shareId: string,
  accessId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedShareId = parseInput(
    resourceIdSchema,
    shareId,
    guarded.context.scope,
  );
  if (!parsedShareId.ok) return parsedShareId.result;
  const parsedAccessId = parseInput(
    resourceIdSchema,
    accessId,
    guarded.context.scope,
  );
  if (!parsedAccessId.ok) return parsedAccessId.result;
  const existing = await readMutationResource(
    () => getShare(parsedShareId.value),
    guarded.context.scope,
    "share",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation({
    actionLabel: "revoke access to this share",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `shares/${encodeURIComponent(parsedShareId.value)}/action`,
    ),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: { deny_access: { access_id: parsedAccessId.value } },
    invalidates: [`/shared-file-systems/shares/${parsedShareId.value}`],
    successMessage: "Share access is being revoked.",
  });
}

export async function createShareSnapshotAction(
  scope: MutationScope,
  input: CreateShareSnapshotInput,
): Promise<MutationResult<ManilaShareSnapshot>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsed = parseInput(
    createShareSnapshotSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const source = await readMutationResource(
    () => getShare(parsed.value.shareId),
    guarded.context.scope,
    "share",
  );
  if (!source.ok) return source.result;
  if (source.value.status.toLowerCase() !== "available") {
    return validationFailure(
      guarded.context.scope,
      "Wait until the source share is available before creating a snapshot.",
    );
  }
  if (source.value.snapshot_support === false) {
    return validationFailure(
      guarded.context.scope,
      "The source share does not support snapshots.",
    );
  }

  return executeOpenStackMutation<ManilaShareSnapshot>({
    actionLabel: "create a share snapshot",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(guarded.context.scope.projectId, "snapshots"),
    method: "POST",
    ...MANILA_REQUEST_VERSION,
    body: {
      snapshot: {
        share_id: parsed.value.shareId,
        force: false,
        name: parsed.value.name,
        description: parsed.value.description || undefined,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/snapshots",
      `/shared-file-systems/shares/${parsed.value.shareId}`,
    ],
    successMessage: `Snapshot ${parsed.value.name} is being created.`,
    transform: shareSnapshotFromPayload,
  });
}

export async function updateShareSnapshotAction(
  scope: MutationScope,
  snapshotId: string,
  input: UpdateShareSnapshotInput,
): Promise<MutationResult<ManilaShareSnapshot>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    snapshotId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(
    updateShareSnapshotSchema,
    input,
    guarded.context.scope,
  );
  if (!parsed.ok) return parsed.result;
  const existing = await readMutationResource(
    () => getShareSnapshot(parsedId.value),
    guarded.context.scope,
    "share snapshot",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation<ManilaShareSnapshot>({
    actionLabel: "edit this share snapshot",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `snapshots/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "PUT",
    ...MANILA_REQUEST_VERSION,
    body: {
      snapshot: {
        display_name: parsed.value.name,
        display_description: parsed.value.description,
      },
    },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/snapshots",
      `/shared-file-systems/snapshots/${parsedId.value}`,
    ],
    successMessage: "Share snapshot details updated.",
    transform: shareSnapshotFromPayload,
  });
}

export async function deleteShareSnapshotAction(
  scope: MutationScope,
  snapshotId: string,
): Promise<MutationResult<null>> {
  const guarded = await activeMutationScope(scope);
  if (!guarded.ok) return guarded.result;
  const parsedId = parseInput(
    resourceIdSchema,
    snapshotId,
    guarded.context.scope,
  );
  if (!parsedId.ok) return parsedId.result;
  const existing = await readMutationResource(
    () => getShareSnapshot(parsedId.value),
    guarded.context.scope,
    "share snapshot",
  );
  if (!existing.ok) return existing.result;

  return executeOpenStackMutation({
    actionLabel: "delete this share snapshot",
    scope: guarded.context.scope,
    ...MANILA_SERVICE,
    path: projectPath(
      guarded.context.scope.projectId,
      `snapshots/${encodeURIComponent(parsedId.value)}`,
    ),
    method: "DELETE",
    ...MANILA_REQUEST_VERSION,
    removedResource: { kind: "share-snapshot", id: parsedId.value },
    invalidates: [
      "/shared-file-systems",
      "/shared-file-systems/snapshots",
      `/shared-file-systems/snapshots/${parsedId.value}`,
    ],
    successMessage: "Share snapshot deletion requested.",
  });
}
