"use server";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { getSession } from "@/lib/session";
import { discoverNetworkCapabilities } from "./capabilities-server";
import { hasNeutronAdministratorRole, neutronResourceOwnedByProject } from "./neutron-access";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { neutronSecurityGroupRbacSupported } from "./neutron-security-group-rbac-support";
import { openstackRequest } from "./request-server";

const securityGroup = z.object({
  id: z.uuid(),
  name: z.string().nullish().transform((name) => name ?? ""),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
});
const groups = z.object({ security_groups: z.array(securityGroup) });
const policies = z.object({
  rbac_policies: z.array(z.object({
    object_type: z.string(),
    object_id: z.uuid(),
    action: z.string(),
    target_project: z.string().nullish(),
    target_tenant: z.string().nullish(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
  })),
});

export type PortSecurityGroupChoice = z.output<typeof securityGroup>;

export async function listPortSecurityGroupChoices(expected: NetworkSharingScope) {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId) throw new Error("No active Neutron region.");
  const { keystoneProjectRoles } = await getSession();
  const read = (path: string, query: URLSearchParams) =>
    openstackRequest({
      regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: `${path}?${query}`,
      errorMode: "throw",
    });
  const groupPath = "/v2.0/security-groups";
  const fields = ["id", "name", "project_id", "tenant_id"];
  async function listGroups(filters: [string, string][] = []) {
    const query = new URLSearchParams([...fields.map((field): [string, string] => ["fields", field]), ...filters]);
    return groups.parse(await read(groupPath, query)).security_groups;
  }
  const supportsSharing = neutronSecurityGroupRbacSupported(await discoverNetworkCapabilities(regionId));
  const admin = hasNeutronAdministratorRole(keystoneProjectRoles);

  // Neutron scopes a member's catalog itself. Admin listings can include
  // unrelated projects, so only include foreign groups with a verified grant.
  if (supportsSharing && !admin) return listGroups();
  const owned = (await listGroups([["project_id", projectId]])).filter(
    (group) => neutronResourceOwnedByProject(group, projectId),
  );
  if (!supportsSharing) return owned;
  const destinations = await Promise.all([projectId, "*"].map(async (target) => {
    const query = new URLSearchParams({
      object_type: "security_group",
      action: "access_as_shared",
      target_project: target,
    });
    const { rbac_policies } = policies.parse(await read("/v2.0/rbac-policies", query));
    const normalizeTarget = (value: string) => value === "*" ? value : normalizeMutationProjectId(value);
    return rbac_policies.filter((policy) => {
      const aliases = [policy.target_project, policy.target_tenant].filter((value) => value != null);
      return policy.object_type === "security_group" &&
        policy.action === "access_as_shared" &&
        aliases.length > 0 &&
        aliases.every((value) => normalizeTarget(value) === normalizeTarget(target));
    });
  }));
  const byId = new Map<string, Set<string>>();
  for (const policy of destinations.flat()) {
    const owner = normalizeMutationProjectId(policy.project_id ?? policy.tenant_id);
    if (!owner || !neutronResourceOwnedByProject(policy, owner)) continue;
    const owners = byId.get(policy.object_id) ?? new Set<string>();
    owners.add(owner);
    byId.set(policy.object_id, owners);
  }
  const choices = new Map(owned.map((group) => [group.id, group]));
  const ids = [...byId.keys()].filter((id) => !choices.has(id));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    for (const group of await listGroups(batch.map((id) => ["id", id]))) {
      if (batch.includes(group.id) &&
        [...(byId.get(group.id) ?? [])].some((owner) => neutronResourceOwnedByProject(group, owner))) {
        choices.set(group.id, group);
      }
    }
  }
  return [...choices.values()];
}
