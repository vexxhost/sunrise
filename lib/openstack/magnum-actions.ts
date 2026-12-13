"use server";

import { unstable_rethrow } from "next/navigation";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { KUBERNETES_VERSION_PATTERN } from "@/lib/openstack/magnum-domain";
import {
  buildClusterTemplatePatch,
  buildClusterTemplateRequest,
} from "@/lib/openstack/magnum-template";
import {
  buildClusterRequest,
  buildClusterResizeRequest,
  buildClusterUpgradeRequest,
  buildNodeGroupRequest,
} from "@/lib/openstack/magnum-lifecycle";
import { deleteMagnumNodeGroup } from "@/lib/openstack/magnum-delete.server";
import { updateMagnumNodeGroupBounds } from "@/lib/openstack/magnum-node-group-bounds.server";
import { MAGNUM_BASELINE_API_VERSION } from "@/lib/openstack/magnum-microversions";
import { guardMagnumMutationContext } from "@/lib/openstack/magnum-mutation-context";
import { magnumResizeCount, type MagnumResizeTarget } from "@/lib/openstack/magnum-resize-receipt";
import { getClusterTemplate, getOwnedClusterStatus, getOwnedNodeGroupStatus } from "@/lib/openstack/magnum-server";
import { magnumClusterId, type MagnumUpgradeTarget } from "@/lib/openstack/magnum-upgrade-receipt";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { OpenStackRequestError } from "@/lib/openstack/request";
import type {
  MagnumClusterTemplate,
  MagnumClusterTemplateMutationInput,
  MagnumClusterMutationInput,
  MagnumClusterNodeGroup,
  MagnumClusterUpgradeInput,
  MagnumCertificate,
  MagnumNodeGroupMutationInput,
} from "@/types/openstack";
import { z } from "zod";

const MAGNUM_SERVICE = {
  serviceType: "container-infra",
  serviceName: "magnum",
} as const;
const MAGNUM_API_VERSION = MAGNUM_BASELINE_API_VERSION;

const optionalText = z.string().trim().max(2048).optional();
const optionalSmallText = z.string().trim().max(255).optional();
const optionalPositiveInteger = z.coerce
  .number()
  .int()
  .min(1)
  .max(1_048_576)
  .optional();
const optionalNonNegativeInteger = z.coerce
  .number()
  .int()
  .min(0)
  .max(1_048_576)
  .optional();

const templateMutationSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a template name.").max(255),
    imageId: z.string().trim().min(1, "Select a node image.").max(255),
    kubernetesVersion: z
      .string()
      .trim()
      .regex(
        KUBERNETES_VERSION_PATTERN,
        "Use a full Kubernetes version such as 1.35.4.",
      ),
    workerFlavorId: z
      .string()
      .trim()
      .min(1, "Select a worker node flavor.")
      .max(255),
    controlPlaneFlavorId: z
      .string()
      .trim()
      .min(1, "Select a control-plane flavor.")
      .max(255),
    networkDriver: z.enum(["cilium", "calico"]),
    externalNetworkId: optionalSmallText,
    dnsNameserver: z.string().trim().max(1024).optional(),
    fixedNetwork: optionalSmallText,
    fixedSubnet: optionalSmallText,
    public: z.boolean(),
    masterLoadBalancerEnabled: z.boolean(),
    apiFloatingIpEnabled: z.boolean(),
    autoHealingEnabled: z.boolean(),
    autoScalingEnabled: z.boolean(),
    cniVersion: optionalSmallText,
    ciliumHubbleUiEnabled: z.boolean(),
    podCidr: z.string().trim().max(64),
    serviceCidr: z.string().trim().max(64),
    clusterDomain: z.string().trim().max(253),
    fixedSubnetCidr: optionalSmallText,
    apiServerFloatingIp: optionalSmallText,
    apiServerCertSans: optionalText,
    apiServerTlsCipherSuites: optionalText,
    kubeletTlsCipherSuites: optionalText,
    kubeletServingCertVerificationEnabled: z.boolean(),
    admissionControlList: optionalText,
    availabilityZone: optionalSmallText,
    controlPlaneAvailabilityZones: optionalSmallText,
    differentFailureDomain: z.boolean(),
    serverGroupPolicies: optionalSmallText,
    octaviaProvider: optionalSmallText,
    octaviaLbAlgorithm: optionalSmallText,
    octaviaLbHealthcheck: z.boolean(),
    apiServerLbFlavor: optionalSmallText,
    apiServerLbAvailabilityZone: optionalSmallText,
    bootVolumeSize: optionalPositiveInteger,
    bootVolumeType: optionalSmallText,
    bootVolumeAvailabilityZone: optionalSmallText,
    dockerVolumeType: optionalSmallText,
    etcdVolumeSize: optionalNonNegativeInteger,
    etcdVolumeType: optionalSmallText,
    cinderCsiEnabled: z.boolean(),
    cinderCsiPluginTag: optionalSmallText,
    manilaCsiEnabled: z.boolean(),
    manilaCsiPluginTag: optionalSmallText,
    manilaCsiShareNetworkId: optionalSmallText,
    csiAttacherTag: optionalSmallText,
    csiLivenessProbeTag: optionalSmallText,
    csiNodeDriverRegistrarTag: optionalSmallText,
    csiProvisionerTag: optionalSmallText,
    csiResizerTag: optionalSmallText,
    csiSnapshotterTag: optionalSmallText,
    cloudProviderTag: optionalSmallText,
    containerInfraPrefix: optionalText,
    keystoneAuthEnabled: z.boolean(),
    auditLogEnabled: z.boolean(),
    auditLogMaxAge: optionalNonNegativeInteger,
    auditLogMaxBackup: optionalNonNegativeInteger,
    auditLogMaxSize: optionalPositiveInteger,
    oidcIssuerUrl: optionalText,
    oidcClientId: optionalSmallText,
    oidcUsernameClaim: optionalSmallText,
    oidcUsernamePrefix: optionalSmallText,
    oidcGroupsClaim: optionalSmallText,
    oidcGroupsPrefix: optionalSmallText,
    httpProxy: optionalText,
    httpsProxy: optionalText,
    noProxy: optionalText,
    customLabels: z
      .record(z.string().trim().min(1).max(255), z.string())
      .optional(),
  })
  .superRefine((value, context) => {
    if (!value.externalNetworkId) {
      context.addIssue({
        code: "custom",
        path: ["externalNetworkId"],
        message:
          "Select the external network required by the current Cluster API driver.",
      });
    }
  });

const resourceIdSchema = z.string().trim().min(1).max(255);
const templateId = z.uuid().toLowerCase();
const templateResponse = z.object({
  uuid: templateId,
  name: templateMutationSchema.shape.name,
  project_id: z.string().min(1).nullish(),
});
type TemplateReceipt = Pick<z.infer<typeof templateResponse>, "uuid" | "name">;
const certificateRequestSchema = z
  .string()
  .trim()
  .min(1, "Generate a certificate signing request before continuing.")
  .max(100_000)
  .refine(
    (value) =>
      value.startsWith("-----BEGIN CERTIFICATE REQUEST-----") &&
      value.endsWith("-----END CERTIFICATE REQUEST-----"),
    "Use a PEM-encoded PKCS#10 certificate signing request.",
  );
const clusterNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a cluster name.")
  .max(242)
  .regex(
    /^[a-zA-Z][a-zA-Z0-9_.-]*$/,
    "Start the name with a letter and use only letters, numbers, dots, dashes, or underscores.",
  );
const nodeGroupNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a node-group name.")
  .max(253)
  .regex(
    /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$/,
    "Use a lowercase RFC 1123 name containing letters, numbers, dashes, or dots.",
  );
const nodeGroupRoleSchema = z
  .string()
  .trim()
  .min(1, "Enter a node-group role.")
  .max(63)
  .regex(
    /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/,
    "Use a lowercase RFC 1123 role containing letters, numbers, or dashes.",
  )
  .refine(
    (value) => value !== "master",
    "Additional control-plane node groups are not supported.",
  );
const clusterMutationSchema = z
  .object({
    name: clusterNameSchema,
    clusterTemplateId: resourceIdSchema,
    networkDriver: z.enum(["cilium", "calico"]),
    controlPlaneCount: z.coerce.number().int().min(1).max(99),
    workerCount: z.coerce.number().int().min(0).max(10_000),
    createTimeout: z.coerce.number().int().min(0).max(1_440),
    keypair: optionalSmallText,
    controlPlaneFlavorId: optionalSmallText,
    workerFlavorId: optionalSmallText,
    fixedNetwork: optionalSmallText,
    fixedSubnet: optionalSmallText,
    masterLoadBalancerEnabled: z.boolean().optional(),
    apiFloatingIpEnabled: z.boolean().optional(),
    podCidr: z.string().trim().max(64).optional(),
    serviceCidr: z.string().trim().max(64).optional(),
    fixedSubnetCidr: z.string().trim().max(64).optional(),
    apiServerFloatingIp: optionalSmallText,
    apiServerCertSans: optionalText,
    kubeletServingCertVerificationEnabled: z.boolean().optional(),
    availabilityZone: optionalSmallText,
    controlPlaneAvailabilityZones: optionalSmallText,
    apiServerLbAvailabilityZone: optionalSmallText,
    bootVolumeType: optionalSmallText,
    bootVolumeAvailabilityZone: optionalSmallText,
    manilaCsiEnabled: z.boolean().optional(),
    manilaCsiShareNetworkId: optionalSmallText,
    oidcIssuerUrl: optionalText,
    oidcClientId: optionalSmallText,
    oidcUsernameClaim: optionalSmallText,
    oidcUsernamePrefix: optionalSmallText,
    oidcGroupsClaim: optionalSmallText,
    oidcGroupsPrefix: optionalSmallText,
  })
  .superRefine((value, context) => {
    if (value.controlPlaneCount % 2 === 0) {
      context.addIssue({
        code: "custom",
        path: ["controlPlaneCount"],
        message: "Control-plane size must be an odd number.",
      });
    }
    if (
      value.masterLoadBalancerEnabled === false &&
      value.controlPlaneCount !== 1
    ) {
      context.addIssue({
        code: "custom",
        path: ["controlPlaneCount"],
        message:
          "A cluster without an API load balancer must use one control-plane node.",
      });
    }
    if (value.manilaCsiEnabled && !value.manilaCsiShareNetworkId) {
      context.addIssue({
        code: "custom",
        path: ["manilaCsiShareNetworkId"],
        message: "Select a project Manila share network or disable Manila CSI.",
      });
    }
    if (value.oidcIssuerUrl && !value.oidcClientId) {
      context.addIssue({
        code: "custom",
        path: ["oidcClientId"],
        message: "Enter an OIDC client ID for the configured issuer.",
      });
    }
  });

const clusterResizeSchema = z.object({
  nodeGroupId: magnumClusterId,
  nodeCount: magnumResizeCount,
});

const clusterUpgradeSchema = z.object({
  clusterTemplateId: magnumClusterId,
  maxBatchSize: z.coerce.number().int().min(1).max(10_000).optional(),
});

const nodeGroupMutationSchema = z
  .object({
    name: nodeGroupNameSchema,
    role: nodeGroupRoleSchema,
    nodeCount: z.coerce.number().int().min(0).max(10_000),
    minNodeCount: z.coerce.number().int().min(0).max(10_000),
    maxNodeCount: z.coerce.number().int().min(0).max(10_000),
    flavorId: optionalSmallText,
    availabilityZone: optionalSmallText,
    serverGroupPolicies: optionalSmallText,
  })
  .superRefine((value, context) => {
    if (value.minNodeCount > value.nodeCount) {
      context.addIssue({
        code: "custom",
        path: ["minNodeCount"],
        message: "Minimum capacity cannot exceed the initial node count.",
      });
    }
    if (value.maxNodeCount < value.nodeCount) {
      context.addIssue({
        code: "custom",
        path: ["maxNodeCount"],
        message:
          "Maximum capacity cannot be lower than the initial node count.",
      });
    }
  });

export type MagnumClusterTemplateInput = z.input<typeof templateMutationSchema>;
export type MagnumClusterInput = z.input<typeof clusterMutationSchema>;
export type MagnumClusterResizeActionInput = z.input<
  typeof clusterResizeSchema
>;
export type MagnumClusterUpgradeActionInput = z.input<
  typeof clusterUpgradeSchema
>;
export type MagnumNodeGroupInput = z.input<typeof nodeGroupMutationSchema>;

function validationFailure(scope: MutationScope, message: string) {
  return mutationFailure(
    { code: "validation-failed", message, retryable: false },
    scope,
  );
}

function parseTemplatePayload(
  payload: unknown,
  projectId: string,
  expectedId?: string,
): TemplateReceipt {
  const { uuid, name, project_id: owner } = z.union([
    templateResponse,
    z.object({ template: templateResponse }).transform(({ template }) => template),
    z.object({ clustertemplate: templateResponse }).transform(({ clustertemplate }) => clustertemplate),
  ]).parse(payload);
  if ((expectedId && uuid !== expectedId) ||
      (owner != null && normalizeMutationProjectId(owner) !== normalizeMutationProjectId(projectId))) {
    throw new Error("Magnum did not return the expected cluster template");
  }
  return { uuid, name };
}

async function guardOwnedTemplate(scope: MutationScope, id: string) {
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  try {
    const template = await getClusterTemplate(id, active.regionId);
    if (templateId.safeParse(template.uuid).data === id &&
        normalizeMutationProjectId(template.project_id) === normalizeMutationProjectId(active.projectId)) {
      return { ok: true, scope: active, template } as const;
    }
    return { ok: false, result: mutationFailure({
      code: "permission-denied", message: "This cluster template is not owned by the active project.", retryable: false,
    }, active) } as const;
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, result: mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "verify this cluster template")
        : { code: "service-error", message: "Could not verify this cluster template. Refresh before continuing.", retryable: true },
      active,
    ) } as const;
  }
}

function parseTemplateInput(
  scope: MutationScope,
  value: MagnumClusterTemplateInput,
) {
  const parsed = templateMutationSchema.safeParse(value);
  return parsed.success
    ? ({ ok: true, value: parsed.data } as const)
    : ({
        ok: false,
        result: validationFailure(
          scope,
          parsed.error.issues[0]?.message ??
            "Review the template configuration and try again.",
        ),
      } as const);
}

export async function createClusterTemplateAction(
  scope: MutationScope,
  input: MagnumClusterTemplateInput,
): Promise<MutationResult<TemplateReceipt>> {
  const parsed = parseTemplateInput(scope, input);
  if (!parsed.ok) return parsed.result;

  return executeOpenStackMutation({
    actionLabel: "create a Kubernetes cluster template",
    scope,
    ...MAGNUM_SERVICE,
    path: "/clustertemplates",
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: buildClusterTemplateRequest(parsed.value),
    invalidates: ["/", "/kubernetes", "/kubernetes/templates"],
    successMessage: `Cluster template ${parsed.value.name} created.`,
    transform: (payload, status) => {
      if (status !== 201) throw new Error("Magnum did not confirm template creation");
      return parseTemplatePayload(payload, scope.projectId);
    },
  });
}

export async function updateClusterTemplateAction(
  scope: MutationScope,
  id: string,
  input: MagnumClusterTemplateInput,
  current: MagnumClusterTemplate,
): Promise<MutationResult<TemplateReceipt>> {
  const parsedId = templateId.safeParse(id);
  if (!parsedId.success || templateId.safeParse(current?.uuid).data !== parsedId.data) {
    return validationFailure(scope, "Select a valid cluster template.");
  }
  const parsed = parseTemplateInput(scope, input);
  if (!parsed.ok) return parsed.result;
  if (current.external_network_id && !parsed.value.externalNetworkId) {
    return validationFailure(
      scope,
      "Magnum cannot remove an external network from an existing template. Keep the network selected or create a new template.",
    );
  }

  const patch = buildClusterTemplatePatch(parsed.value, current);
  if (!patch.length) return validationFailure(scope, "No template settings changed.");
  const owned = await guardOwnedTemplate(scope, parsedId.data);
  if (!owned.ok) return owned.result;

  return executeOpenStackMutation({
    actionLabel: "edit this Kubernetes cluster template",
    scope: owned.scope,
    ...MAGNUM_SERVICE,
    path: `/clustertemplates/${encodeURIComponent(parsedId.data)}`,
    method: "PATCH",
    apiVersion: MAGNUM_API_VERSION,
    body: patch,
    invalidates: [
      "/kubernetes",
      "/kubernetes/templates",
      `/kubernetes/templates/${parsedId.data}`,
    ],
    successMessage: "Cluster template updated.",
    transform: (payload, status) => {
      if (status !== 200) throw new Error("Magnum did not confirm the template update");
      return parseTemplatePayload(payload, owned.scope.projectId, parsedId.data);
    },
  });
}

export async function deleteClusterTemplateAction(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<TemplateReceipt>> {
  const parsedId = templateId.safeParse(id);
  if (!parsedId.success) {
    return validationFailure(scope, "Select a valid cluster template.");
  }

  const owned = await guardOwnedTemplate(scope, parsedId.data);
  if (!owned.ok) return owned.result;
  const name = templateResponse.shape.name.safeParse(owned.template.name);
  if (!name.success) return validationFailure(owned.scope, "Could not verify the cluster template name.");

  return executeOpenStackMutation({
    actionLabel: "delete this Kubernetes cluster template",
    scope: owned.scope,
    ...MAGNUM_SERVICE,
    path: `/clustertemplates/${encodeURIComponent(parsedId.data)}`,
    method: "DELETE",
    apiVersion: MAGNUM_API_VERSION,
    invalidates: ["/kubernetes", "/kubernetes/templates", `/kubernetes/templates/${parsedId.data}`],
    successMessage: "Cluster template deleted.",
    transform: (_, status) => {
      if (status !== 204) throw new Error("Magnum did not confirm template deletion");
      return { uuid: parsedId.data, name: name.data };
    },
  });
}

function parseAcceptedResource(payload: unknown, resource: string) {
  if (!payload || typeof payload !== "object") {
    throw new Error(`Magnum did not return a ${resource} ID`);
  }
  const uuid = (payload as { uuid?: unknown }).uuid;
  if (typeof uuid !== "string" || !uuid) {
    throw new Error(`Magnum did not return a ${resource} ID`);
  }
  return { uuid };
}

function parseNodeGroup(payload: unknown) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Magnum did not return a node group");
  }
  const wrapped = payload as {
    nodegroup?: MagnumClusterNodeGroup;
    uuid?: string;
  };
  const nodeGroup = wrapped.nodegroup ?? (wrapped.uuid ? payload : undefined);
  if (!nodeGroup || !(nodeGroup as MagnumClusterNodeGroup).uuid) {
    throw new Error("Magnum did not return a node-group ID");
  }
  return nodeGroup as MagnumClusterNodeGroup;
}

function parseCertificate(payload: unknown) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Magnum did not return a signed certificate");
  }
  const wrapped = payload as {
    certificate?: MagnumCertificate;
    cluster_uuid?: string;
    csr?: string;
    pem?: string;
  };
  const certificate = wrapped.certificate ?? wrapped;
  if (!certificate.cluster_uuid || !certificate.pem) {
    throw new Error("Magnum did not return a signed certificate");
  }
  return certificate as MagnumCertificate;
}

export async function createClusterAction(
  scope: MutationScope,
  input: MagnumClusterInput,
): Promise<MutationResult<{ uuid: string }>> {
  const parsed = clusterMutationSchema.safeParse(input);
  if (!parsed.success) {
    return validationFailure(
      scope,
      parsed.error.issues[0]?.message ?? "Review the cluster configuration.",
    );
  }
  const value = parsed.data as MagnumClusterMutationInput;
  return executeOpenStackMutation({
    actionLabel: "create a Kubernetes cluster",
    scope,
    ...MAGNUM_SERVICE,
    path: "/clusters",
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: buildClusterRequest(value),
    invalidates: ["/", "/kubernetes", "/kubernetes/clusters"],
    successMessage: `Cluster ${value.name} creation started.`,
    transform: (payload) => parseAcceptedResource(payload, "cluster"),
  });
}

export async function resizeClusterAction(
  scope: MutationScope,
  id: string,
  input: MagnumClusterResizeActionInput,
): Promise<MutationResult<MagnumResizeTarget & { nodeGroupId: string }>> {
  const parsedId = magnumClusterId.safeParse(id);
  const parsed = clusterResizeSchema.safeParse(input);
  if (!parsedId.success)
    return validationFailure(scope, "Select a valid cluster.");
  if (!parsed.success) {
    return validationFailure(
      scope,
      parsed.error.issues[0]?.message ?? "Review the requested capacity.",
    );
  }
  const { nodeGroupId, nodeCount } = parsed.data;
  const clusterId = parsedId.data;
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  let cluster;
  let group;
  try {
    cluster = await getOwnedClusterStatus(clusterId, regionId, active.projectId);
    if (cluster && !cluster.status?.startsWith("DELETE_")) {
      group = await getOwnedNodeGroupStatus(clusterId, nodeGroupId, regionId, active.projectId);
    }
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, "verify this node group"), active);
    }
    return mutationFailure({
      code: "service-error", message: "Could not verify the current node group. Refresh and try again.", retryable: true,
    }, active);
  }
  if (!cluster || !group || group.nodeCount === undefined) {
    return mutationFailure({
      code: "not-found", message: "Could not verify this node group and its current capacity in the active project.", retryable: false,
    }, active);
  }
  if (group.status?.startsWith("DELETE_") || group.status?.endsWith("_IN_PROGRESS")) {
    return mutationFailure({
      code: "conflict", message: "Wait for the current node-group operation to finish before resizing.", retryable: true,
    }, active);
  }
  if (group.role === "master") {
    if (nodeCount < 1 || nodeCount % 2 === 0) {
      return validationFailure(active, "Control-plane size must be an odd number of at least one.");
    }
  } else {
    if (cluster.autoScalingEnabled) {
      return validationFailure(
        active,
        "Cluster Autoscaler controls desired worker capacity. Update this node group's minimum and maximum instead.",
      );
    }
    if (nodeCount < (group.minNodeCount ?? 0)) {
      return validationFailure(active, `Node count cannot be lower than the minimum of ${group.minNodeCount}.`);
    }
    if (group.maxNodeCount && nodeCount > group.maxNodeCount) {
      return validationFailure(active, `Node count cannot exceed the maximum of ${group.maxNodeCount}.`);
    }
  }
  const previousNodeCount = group.nodeCount;
  if (nodeCount === previousNodeCount) {
    return validationFailure(active, "Choose a node count different from the current capacity.");
  }
  const canVerifyFailure = Boolean(group.status && group.status !== "UPDATE_FAILED");
  return executeOpenStackMutation({
    actionLabel: "resize this Kubernetes cluster",
    scope: active,
    ...MAGNUM_SERVICE,
    path: `/clusters/${encodeURIComponent(parsedId.data)}/actions/resize`,
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: buildClusterResizeRequest({ nodeGroup: nodeGroupId, nodeCount }),
    invalidates: [
      "/",
      "/kubernetes",
      "/kubernetes/clusters",
      `/kubernetes/clusters/${parsedId.data}`,
    ],
    successMessage: "Node group resize started.",
    transform: (payload, status) => {
      const { uuid } = parseAcceptedResource(payload, "cluster");
      if (status !== 202 || magnumClusterId.safeParse(uuid).data !== clusterId) {
        throw new Error("Magnum did not acknowledge the resize for this cluster");
      }
      return { clusterId, nodeGroupId, previousNodeCount, nodeCount, canVerifyFailure };
    },
  });
}

export async function upgradeClusterAction(
  scope: MutationScope,
  id: string,
  input: MagnumClusterUpgradeActionInput,
): Promise<MutationResult<MagnumUpgradeTarget & { uuid: string }>> {
  const parsedId = magnumClusterId.safeParse(id);
  const parsed = clusterUpgradeSchema.safeParse(input);
  if (!parsedId.success)
    return validationFailure(scope, "Select a valid cluster.");
  if (!parsed.success) {
    return validationFailure(
      scope,
      parsed.error.issues[0]?.message ?? "Review the upgrade configuration.",
    );
  }
  const value = parsed.data as MagnumClusterUpgradeInput;
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  let cluster;
  try {
    cluster = await getOwnedClusterStatus(parsedId.data, active.regionId!, active.projectId);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, "verify this cluster"), active);
    }
    return mutationFailure({
      code: "service-error", message: "Could not verify the current cluster template. Refresh and try again.", retryable: true,
    }, active);
  }
  if (!cluster) {
    return mutationFailure({
      code: "not-found", message: "This cluster is not available in the active project.", retryable: false,
    }, active);
  }
  const previousTemplateId = cluster.templateId;
  const targetTemplateId = value.clusterTemplateId;
  if (!previousTemplateId || previousTemplateId === targetTemplateId) {
    return validationFailure(active, "Select a different template from the cluster's current template.");
  }
  return executeOpenStackMutation({
    actionLabel: "upgrade this Kubernetes cluster",
    scope: active,
    ...MAGNUM_SERVICE,
    path: `/clusters/${encodeURIComponent(parsedId.data)}/actions/upgrade`,
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: buildClusterUpgradeRequest(value),
    invalidates: [
      "/",
      "/kubernetes",
      "/kubernetes/clusters",
      `/kubernetes/clusters/${parsedId.data}`,
    ],
    successMessage: "Cluster-wide Kubernetes upgrade started.",
    transform: (payload, status) => {
      const { uuid } = parseAcceptedResource(payload, "cluster");
      if (status !== 202 || magnumClusterId.safeParse(uuid).data !== parsedId.data) {
        throw new Error("Magnum did not acknowledge the upgrade for this cluster");
      }
      return { uuid: parsedId.data, previousTemplateId, targetTemplateId };
    },
  });
}

export async function signClusterCertificateAction(
  scope: MutationScope,
  clusterId: string,
  csr: string,
): Promise<MutationResult<MagnumCertificate>> {
  const parsedClusterId = resourceIdSchema.safeParse(clusterId);
  const parsedCsr = certificateRequestSchema.safeParse(csr);
  if (!parsedClusterId.success) {
    return validationFailure(scope, "Select a valid cluster.");
  }
  if (!parsedCsr.success) {
    return validationFailure(
      scope,
      parsedCsr.error.issues[0]?.message ??
        "Generate a valid certificate signing request.",
    );
  }

  return executeOpenStackMutation({
    actionLabel: "sign a Kubernetes client certificate",
    scope,
    ...MAGNUM_SERVICE,
    path: "/certificates",
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: {
      cluster_uuid: parsedClusterId.data,
      csr: parsedCsr.data,
    },
    successMessage: "Kubernetes client certificate generated.",
    transform: parseCertificate,
  });
}

export async function createClusterNodeGroupAction(
  scope: MutationScope,
  clusterId: string,
  input: MagnumNodeGroupInput,
): Promise<MutationResult<MagnumClusterNodeGroup>> {
  const parsedClusterId = resourceIdSchema.safeParse(clusterId);
  const parsed = nodeGroupMutationSchema.safeParse(input);
  if (!parsedClusterId.success)
    return validationFailure(scope, "Select a valid cluster.");
  if (!parsed.success) {
    return validationFailure(
      scope,
      parsed.error.issues[0]?.message ?? "Review the node-group configuration.",
    );
  }
  const value = parsed.data as MagnumNodeGroupMutationInput;
  return executeOpenStackMutation({
    actionLabel: "create a Kubernetes node group",
    scope,
    ...MAGNUM_SERVICE,
    path: `/clusters/${encodeURIComponent(parsedClusterId.data)}/nodegroups`,
    method: "POST",
    apiVersion: MAGNUM_API_VERSION,
    body: buildNodeGroupRequest(value),
    invalidates: [
      "/kubernetes",
      "/kubernetes/clusters",
      `/kubernetes/clusters/${parsedClusterId.data}`,
    ],
    successMessage: `Node group ${value.name} creation started.`,
    transform: parseNodeGroup,
  });
}

export async function updateClusterNodeGroupAction(
  scope: MutationScope,
  clusterId: string,
  nodeGroupId: string,
  input: unknown,
) {
  return updateMagnumNodeGroupBounds(scope, clusterId, nodeGroupId, input);
}

export async function deleteClusterNodeGroupAction(
  scope: MutationScope,
  clusterId: string,
  nodeGroupId: string,
) {
  return deleteMagnumNodeGroup(scope, clusterId, nodeGroupId);
}
