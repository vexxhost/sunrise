"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getServicePolicy } from "@/lib/deployment-config";
import { extensionSupport } from "./capabilities";
import { discoverNetworkCapabilities, NEUTRON_RBAC_POLICIES_EXTENSION, NEUTRON_RBAC_SUBNET_POOL_EXTENSION } from "./capabilities-server";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronAdministratorRole, hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "./neutron-access";
import { assertOwnedNeutronAddressGroup } from "./neutron-address-group-ownership";
import { neutronAddressGroupRbacSupported } from "./neutron-address-group-rbac-support";
import { neutronCatalogNextMarker, readNeutronCatalogPages } from "./neutron-catalog-pagination";
import { neutronAddressScopeRbacSupported, neutronSubnetPoolRbacSupported } from "./neutron-ipam-rbac-support";
import {
  isNeutronGrantResource,
  neutronGrantResourceLabels,
  neutronGrantResourceNoun,
  type NeutronGrantResource as GrantResource,
} from "./neutron-rbac-inventory";
import { neutronQosRbacSupported } from "./neutron-qos-rbac-support";
import { neutronSecurityGroupRbacSupported } from "./neutron-security-group-rbac-support";
import { assertOwnedNeutronSecurityGroup } from "./neutron-security-group-ownership";
import {
  networkProjectAccess,
  networkProjectPolicyActions,
  networkShareProjectId,
  type NetworkGrantChoice,
  type NetworkProjectAccess,
  type NetworkProjectShare,
  type NetworkProjectShares,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "./neutron-network-sharing";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceType: "network", serviceName: "neutron" } as const;
const policiesPath = "/v2.0/rbac-policies";
const networksPath = "/v2.0/networks";
const securityGroupsPath = "/v2.0/security-groups";
const simpleResourceCollections = {
  qos_policy: { path: "/v2.0/qos/policies", key: "policies", item: "policy" },
  address_scope: { path: "/v2.0/address-scopes", key: "address_scopes", item: "address_scope" },
  subnetpool: { path: "/v2.0/subnetpools", key: "subnetpools", item: "subnetpool" },
} as const;
const resourceCollections = {
  network: { path: networksPath, key: "networks" },
  address_group: { path: "/v2.0/address-groups", key: "address_groups" },
  security_group: { path: securityGroupsPath, key: "security_groups" },
  ...simpleResourceCollections,
} satisfies Record<GrantResource, { path: string; key: string }>;
const policyActions = networkProjectPolicyActions;
const uuid = z.uuid().toLowerCase();
const projectFields = {
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
};
const resourceIdentity = z.object({ id: uuid, ...projectFields });
const networkIdentity = resourceIdentity.extend({
  "router:external": z.boolean().optional(),
});
const networkSchema = z.object({ network: networkIdentity });
const grantChoicesSchema = z.array(networkIdentity.extend({
  name: z.string().nullish(),
  "router:external": z.boolean().nullish(),
}));
const policySchema = z.object({
  id: uuid,
  object_id: uuid,
  object_type: z.string(),
  action: z.string(),
  ...projectFields,
  target_project: z.string().nullish(),
  target_tenant: z.string().nullish(),
});
const policiesSchema = z.object({
  rbac_policies: z.array(policySchema),
  rbac_policies_links: z.unknown().optional(),
});
const onePolicySchema = z.object({ rbac_policy: policySchema });
const changeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("grant"), targetProjectId: networkShareProjectId }),
  z.strictObject({
    kind: z.literal("revoke"),
    targetProjectId: networkShareProjectId,
    policyId: uuid,
  }),
  z.strictObject({
    kind: z.literal("retarget"),
    targetProjectId: networkShareProjectId,
    newTargetProjectId: networkShareProjectId,
    policyId: uuid,
  }),
]);

function sameProject(left: string, right: string) {
  return normalizeMutationProjectId(left) === normalizeMutationProjectId(right);
}

function read(scope: NetworkSharingScope, path: string) {
  return openstackRequest({
    ...service,
    regionId: scope.regionId,
    path,
    errorMode: "throw",
  });
}

async function assertNetworkOwner(
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
) {
  const payload = networkSchema.safeParse(await read(scope, `${networksPath}/${networkId}`));
  if (!payload.success || payload.data.network.id !== networkId) {
    throw new OpenStackPayloadError("Invalid Neutron network response");
  }
  if (!neutronResourceOwnedByProject(payload.data.network, scope.projectId)) {
    throw new OpenStackRequestError(403, "Network not owned by the active project");
  }
  if (access === "gateway" && payload.data.network["router:external"] === undefined) {
    throw new OpenStackRequestError(404, "External networking is unavailable");
  }
}

async function assertGrantSupport(scope: NetworkSharingScope, resource: GrantResource) {
  if (resource === "network") return;
  const capabilities = await discoverNetworkCapabilities(scope.regionId);
  let supported = false;
  switch (resource) {
    case "address_group":
      supported = await neutronAddressGroupRbacSupported(scope, capabilities);
      break;
    case "security_group":
      supported = neutronSecurityGroupRbacSupported(capabilities);
      break;
    case "qos_policy":
      supported = neutronQosRbacSupported(capabilities);
      break;
    case "address_scope":
      supported = neutronAddressScopeRbacSupported(capabilities);
      break;
    case "subnetpool":
      supported = await neutronSubnetPoolRbacSupported(scope, capabilities);
      break;
  }
  if (!supported) throw new OpenStackRequestError(404, `${neutronGrantResourceLabels[resource]} sharing is unavailable in this region`);
}

async function assertGrantOwner(
  scope: NetworkSharingScope,
  id: string,
  access: NetworkProjectAccess,
  resource: GrantResource,
) {
  if (resource === "network") return assertNetworkOwner(scope, id, access);
  await assertGrantSupport(scope, resource);
  if (resource === "address_group")
    return assertOwnedNeutronAddressGroup(scope.regionId, scope.projectId, id);

  if (resource === "security_group")
    return assertOwnedNeutronSecurityGroup(scope.regionId, scope.projectId, id);

  return assertSimpleGrantOwner(scope, id, resource);
}

async function assertSimpleGrantOwner(scope: NetworkSharingScope, id: string, resource: keyof typeof simpleResourceCollections) {
  const { path, item } = simpleResourceCollections[resource];
  const noun = neutronGrantResourceNoun(resource);
  const parsed = z.object({ [item]: resourceIdentity }).safeParse(await read(scope, `${path}/${id}`));
  if (!parsed.success || parsed.data[item]?.id !== id)
    throw new OpenStackPayloadError(`Invalid Neutron ${noun} response`);
  if (!neutronResourceOwnedByProject(parsed.data[item], scope.projectId))
    throw new OpenStackRequestError(403, `${neutronGrantResourceLabels[resource]} not owned by the active project`);
}

function policyShare(
  policy: z.infer<typeof policySchema>,
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
  resource: GrantResource,
): NetworkProjectShare | null {
  if (
    policy.object_type !== resource ||
    policy.object_id !== networkId ||
    policy.action !== policyActions[access] ||
    !neutronResourceOwnedByProject(policy, scope.projectId)
  ) return null;
  const { target_project, target_tenant } = policy;
  const target = target_project ?? target_tenant;
  if (
    !target ||
    (target_project != null && target_tenant != null && !sameProject(target_project, target_tenant))
  ) {
    throw new OpenStackPayloadError("Invalid Neutron RBAC target");
  }
  return { id: policy.id, targetProjectId: target };
}

async function readShares(
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
  resource: GrantResource,
  filterResourceType = true,
): Promise<NetworkProjectShares> {
  const query = new URLSearchParams({
    project_id: scope.projectId,
    ...(filterResourceType ? { object_type: resource } : {}),
    object_id: networkId,
    action: policyActions[access],
  });
  const policies = await readNeutronCatalogPages(policiesPath, query, async (pageQuery) => {
    const page = policiesSchema.parse(await read(scope, `${policiesPath}?${pageQuery}`));
    return { rows: page.rbac_policies, links: page.rbac_policies_links };
  });
  const shares = new Map<string, NetworkProjectShare>();
  let sharedWithAll = false;
  for (const policy of policies) {
    const share = policyShare(policy, scope, networkId, access, resource);
    if (!share) continue;
    if (share.targetProjectId === "*") sharedWithAll = true;
    else shares.set(share.id, share);
  }
  return { shares: [...shares.values()], sharedWithAll };
}

async function networkReadScope(expectedScope: NetworkSharingScope): Promise<NetworkSharingScope> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }
  return { projectId, regionId };
}

export async function listOwnedNeutronGrantChoices(expected: NetworkSharingScope, resource: GrantResource): Promise<NetworkGrantChoice[]> {
  const scope = await networkReadScope(expected);
  if (!isNeutronGrantResource(resource)) throw new Error("Invalid Neutron grant resource.");
  const { path, key } = resourceCollections[resource];
  await assertGrantSupport(scope, resource);
  const query = new URLSearchParams({ project_id: scope.projectId, limit: "100", sort_key: "id", sort_dir: "asc" });
  const choices = new Map<string, NetworkGrantChoice>();
  const seen = new Set<string>();
  for (let pageIndex = 0; pageIndex < 25; pageIndex++) {
    const page = z.record(z.string(), z.unknown()).parse(await read(scope, `${path}?${query}`));
    const choicesPage = grantChoicesSchema.parse(page[key]);
    for (const network of choicesPage) {
      if (!neutronResourceOwnedByProject(network, scope.projectId)) continue;
      choices.set(network.id, {
        id: network.id,
        name: network.name?.trim() ?? "",
        project_id: scope.projectId,
        "router:external": network["router:external"] ?? undefined,
      });
    }
    const marker = neutronCatalogNextMarker(page[`${key}_links`], path, choicesPage.at(-1)?.id);
    if (!marker) return [...choices.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (seen.has(marker)) throw new Error("Repeated Neutron grant catalog marker.");
    seen.add(marker);
    query.set("marker", marker);
  }
  throw new Error("Neutron grant catalog exceeded its page budget.");
}

export async function listOwnedNetworkGrantChoices(expected: NetworkSharingScope) {
  return listOwnedNeutronGrantChoices(expected, "network");
}

export async function listNetworkProjectShares(
  expectedScope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess = "shared",
): Promise<NetworkProjectShares> {
  const scope = await networkReadScope(expectedScope);
  const id = uuid.parse(networkId);
  const mode = networkProjectAccess.parse(access);
  await assertNetworkOwner(scope, id, mode);
  return readShares(scope, id, mode, "network");
}

export async function listNeutronResourceProjectShares(
  expectedScope: NetworkSharingScope,
  groupId: string,
  resource: Exclude<GrantResource, "network">,
) {
  const scope = await networkReadScope(expectedScope);
  const id = uuid.parse(groupId);
  if (!isNeutronGrantResource(resource)) {
    throw new Error("Invalid Neutron grant resource.");
  }
  await assertGrantOwner(scope, id, "shared", resource);
  return readShares(scope, id, "shared", resource);
}

export async function listSubnetPoolScopeChangeShares(expectedScope: NetworkSharingScope, poolId: string): Promise<NetworkProjectShares> {
  const scope = await networkReadScope(expectedScope);
  const id = uuid.parse(poolId);
  const capabilities = await discoverNetworkCapabilities(scope.regionId);
  const rbac = extensionSupport(capabilities, NEUTRON_RBAC_POLICIES_EXTENSION, "Neutron RBAC policies");
  if (rbac.status === "unknown") throw new Error("Could not verify Neutron RBAC support.");
  if (rbac.status === "unsupported") return { shares: [], sharedWithAll: false };

  await assertSimpleGrantOwner(scope, id, "subnetpool");
  const subnetPoolRbac = extensionSupport(capabilities, NEUTRON_RBAC_SUBNET_POOL_EXTENSION, "Subnet pool sharing");
  // Some clouds support subnet pool grants without advertising the type. The
  // generic catalog can still verify grants by object ID without a type filter.
  return readShares(scope, id, "shared", "subnetpool", subnetPoolRbac.status === "supported");
}

export async function changeNeutronProjectShare(
  expectedScope: NetworkSharingScope,
  networkId: string,
  input: NetworkProjectShareChange,
  access: NetworkProjectAccess,
  resource: GrantResource,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) return guarded.result;
  const { projectId, regionId } = guarded.context.scope;
  const id = uuid.safeParse(networkId);
  const change = changeSchema.safeParse(input);
  const mode = networkProjectAccess.safeParse(access);
  const resourceLabel = isNeutronGrantResource(resource) ? neutronGrantResourceLabels[resource] : null;
  const label = isNeutronGrantResource(resource) ? neutronGrantResourceNoun(resource) : null;
  const validation = (message: string) => mutationFailure(
    { code: "validation-failed", message, retryable: false },
    guarded.context.scope,
  );
  if (!label || !id.success || !change.success || !mode.success ||
    (resource !== "network" && mode.data !== "shared")) {
    return validation(`Choose a valid ${label ?? "resource"}, access type, and target project.`);
  }
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    return mutationFailure(
      { code: "service-unavailable", message: "Networking is unavailable in this region.", retryable: false },
      guarded.context.scope,
    );
  }
  const scope = { projectId, regionId };
  const gateway = mode.data === "gateway";
  if (gateway || resource !== "network") {
    const { keystoneProjectRoles } = await getSession();
    if (gateway ? !hasNeutronAdministratorRole(keystoneProjectRoles) : !hasNeutronNetworkSharingRole(keystoneProjectRoles)) {
      return mutationFailure(mutationErrorForStatus(403, gateway ? "manage gateway access" : `manage ${label} sharing`), scope);
    }
  }
  const command = change.data;
  if (sameProject(command.targetProjectId, projectId)) {
    return validation(`Choose a project other than the ${label} owner.`);
  }
  const replacement = command.kind === "retarget"
    ? normalizeMutationProjectId(command.newTargetProjectId)
    : undefined;
  if (replacement && sameProject(replacement, projectId)) {
    return validation(`Choose a project other than the ${label} owner.`);
  }
  if (replacement && sameProject(replacement, command.targetProjectId)) {
    return validation("Choose a different target project.");
  }
  const verb = command.kind === "retarget"
    ? "change the target project"
    : gateway
      ? (command.kind === "grant" ? "grant gateway access" : "revoke gateway access")
      : (command.kind === "grant" ? `share this ${label}` : `revoke this ${label} share`);

  try {
    await assertGrantOwner(scope, id.data, mode.data, resource);
    const resourcePaths = {
      network: ["/networking/networks", "/networking/networks/shared", `/networking/networks/${id.data}`],
      address_group: ["/networking/address-groups", `/networking/address-groups/${id.data}`, "/networking/security-groups"],
      security_group: ["/networking/security-groups", `/networking/security-groups/${id.data}`, "/networking/ports"],
      qos_policy: ["/networking/qos-policies", `/networking/qos-policies/${id.data}`, "/networking/networks", "/networking/ports", "/networking/routers", "/networking/floating-ips"],
      address_scope: ["/networking/address-scopes", `/networking/address-scopes/${id.data}`],
      subnetpool: ["/networking/subnet-pools", `/networking/subnet-pools/${id.data}`],
    };
    const mutation = {
      ...service,
      scope,
      actionLabel: verb,
      invalidates: [
        ...resourcePaths[resource],
        "/networking/rbac-policies",
        ...(gateway ? ["/networking/routers", "/networking/floating-ips"] : []),
      ],
      transform: () => null,
    };
    const grantTarget = normalizeMutationProjectId(command.targetProjectId);
    const newTarget = command.kind === "grant" ? grantTarget : replacement;
    if (newTarget) {
      const { shares } = await readShares(scope, id.data, mode.data, resource);
      if (shares.some((share) => sameProject(share.targetProjectId, newTarget))) {
        return validation(gateway
          ? "That project already has an explicit gateway grant."
          : `This ${label} is already shared with that project.`);
      }
    }
    if (command.kind === "grant") {
      return await executeOpenStackMutation({
        ...mutation,
        method: "POST",
        path: policiesPath,
        body: { rbac_policy: {
          object_type: resource,
          object_id: id.data,
          action: policyActions[mode.data],
          // target_tenant is the original wire field, retained by Neutron 2025.2.
          target_tenant: grantTarget,
        } },
        successMessage: gateway ? "Gateway access granted." : `${resourceLabel} shared.`,
        transform: (payload) => {
          const { rbac_policy: created } = onePolicySchema.parse(payload);
          const share = policyShare(created, scope, id.data, mode.data, resource);
          if (!share || !sameProject(share.targetProjectId, grantTarget)) {
            throw new OpenStackPayloadError("Unexpected Neutron RBAC create response");
          }
          return null;
        },
      });
    }

    const path = `${policiesPath}/${command.policyId}`;
    const { rbac_policy: policy } = onePolicySchema.parse(await read(scope, path));
    const share = policyShare(policy, scope, id.data, mode.data, resource);
    if (
      share?.id !== command.policyId ||
      !sameProject(share.targetProjectId, command.targetProjectId)
    ) {
      return validation(`This grant no longer matches the selected ${label} and project. Refresh and try again.`);
    }
    const result = replacement
      ? await executeOpenStackMutation({
          ...mutation,
          method: "PUT",
          path,
          body: { rbac_policy: { target_tenant: replacement } },
          successMessage: "Target project changed.",
          transform: (payload) => {
            const { rbac_policy: updated } = onePolicySchema.parse(payload);
            const updatedShare = policyShare(updated, scope, id.data, mode.data, resource);
            if (updatedShare?.id !== command.policyId || !sameProject(updatedShare.targetProjectId, replacement)) {
              throw new OpenStackPayloadError("Unexpected Neutron RBAC update response");
            }
            return null;
          },
        })
      : await executeOpenStackMutation({
          ...mutation,
          method: "DELETE",
          path,
          successMessage: gateway ? "Gateway access revoked." : `${resourceLabel} sharing revoked.`,
        });
    if (!result.ok && result.error.status === 409) {
      const blocked = replacement ? "Neutron blocked the target change." : "Neutron blocked revocation.";
      return mutationFailure({
        ...result.error,
        message: gateway
          ? `${blocked} Check for router gateways still using this network, then try again.`
          : `${blocked} Check whether the current target project still has ${ {
            address_group: "security group rules using this address group",
            security_group: "ports using this security group",
            qos_policy: "resources using this QoS policy, such as ports or networks",
            address_scope: "subnet pools using this address scope",
            subnetpool: "subnets allocated from this subnet pool",
            network: "ports on this network",
          }[resource]}.`,
      }, scope);
    }
    return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, verb), scope);
    }
    return mutationFailure(
      {
        code: "service-error",
        message: gateway
          ? "Could not verify gateway access with Neutron. Refresh and try again."
          : `Could not verify ${label} sharing with Neutron. Refresh and try again.`,
        retryable: true,
      },
      scope,
    );
  }
}

export async function changeNetworkProjectShare(
  expectedScope: NetworkSharingScope,
  networkId: string,
  input: NetworkProjectShareChange,
  access: NetworkProjectAccess = "shared",
) {
  return changeNeutronProjectShare(expectedScope, networkId, input, access, "network");
}

export async function changeAddressGroupProjectShare(expectedScope: NetworkSharingScope, groupId: string, input: NetworkProjectShareChange) {
  return changeNeutronProjectShare(expectedScope, groupId, input, "shared", "address_group");
}

export async function changeSecurityGroupProjectShare(expectedScope: NetworkSharingScope, groupId: string, input: NetworkProjectShareChange) {
  return changeNeutronProjectShare(expectedScope, groupId, input, "shared", "security_group");
}
