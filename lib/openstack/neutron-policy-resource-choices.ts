"use server";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { getSession } from "@/lib/session";
import { discoverNetworkCapabilities } from "./capabilities-server";
import { hasNeutronAdministratorRole, neutronResourceOwnedByProject } from "./neutron-access";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { neutronQosRbacSupported } from "./neutron-qos-rbac-support";
import { neutronSecurityGroupRbacSupported } from "./neutron-security-group-rbac-support";
import { openstackRequest } from "./request-server";

const id = z.uuid().toLowerCase();
const resourceChoice = z.object({
  id,
  name: z.string().nullish().transform((name) => name ?? ""),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
});
const choicesSchema = z.array(resourceChoice);
const policies = z.object({
  rbac_policies: z.array(z.object({
    id,
    object_type: z.string(),
    object_id: id,
    action: z.string(),
    target_project: z.string().nullish(),
    target_tenant: z.string().nullish(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
  })),
  rbac_policies_links: z.unknown().optional(),
});

export type PortSecurityGroupChoice = z.output<typeof resourceChoice>;
export type QosPolicyChoice = z.output<typeof resourceChoice>;

const catalogs = {
  security_group: {
    path: "/v2.0/security-groups",
    key: "security_groups",
    supportsSharing: neutronSecurityGroupRbacSupported,
  },
  qos_policy: {
    path: "/v2.0/qos/policies",
    key: "policies",
    supportsSharing: neutronQosRbacSupported,
  },
} as const;

async function listChoices(
  expected: NetworkSharingScope,
  objectType: keyof typeof catalogs,
  resourceId?: string,
) {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId) throw new Error("No active Neutron region.");
  const { keystoneProjectRoles } = await getSession();
  const requestedId = resourceId === undefined ? undefined : id.parse(resourceId);
  const read = (path: string, query: URLSearchParams) =>
    openstackRequest({
      regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: `${path}?${query}`,
      errorMode: "throw",
    });
  const { path, key, supportsSharing } = catalogs[objectType];
  const fields = ["id", "name", "project_id", "tenant_id"];
  async function listResources(filters: [string, string][] = []) {
    const query = new URLSearchParams([...fields.map((field): [string, string] => ["fields", field]), ...filters]);
    if (requestedId) query.set("id", requestedId);
    const records = await readNeutronCatalogPages(path, query, async (pageQuery) => {
      const page = z.record(z.string(), z.unknown()).parse(await read(path, pageQuery));
      return { rows: choicesSchema.parse(page[key]), links: page[`${key}_links`] };
    });
    const matches = requestedId ? records.filter((row) => row.id === requestedId) : records;
    return [...new Map(matches.map((row) => [row.id, row])).values()];
  }
  const sharingAvailable = supportsSharing(await discoverNetworkCapabilities(regionId));
  const admin = hasNeutronAdministratorRole(keystoneProjectRoles);

  // Neutron scopes a member's catalog itself. Admin listings can include
  // unrelated projects, so only include foreign groups with a verified grant.
  if (sharingAvailable && !admin) return listResources();
  const owned = (await listResources([["project_id", projectId]])).filter(
    (resource) => neutronResourceOwnedByProject(resource, projectId),
  );
  if (!sharingAvailable || (requestedId && owned.length)) return owned;
  const destinations = await Promise.all([projectId, "*"].map(async (target) => {
    const query = new URLSearchParams({
      object_type: objectType,
      action: "access_as_shared",
      target_project: target,
    });
    if (requestedId) query.set("object_id", requestedId);
    const policyPath = "/v2.0/rbac-policies";
    const grants = await readNeutronCatalogPages(policyPath, query, async (pageQuery) => {
      const { rbac_policies: rows, rbac_policies_links: links } =
        policies.parse(await read(policyPath, pageQuery));
      return { rows, links };
    });
    const normalizeTarget = (value: string) => value === "*" ? value : normalizeMutationProjectId(value);
    return grants.filter((policy) => {
      const aliases = [policy.target_project, policy.target_tenant].filter((value) => value != null);
      return policy.object_type === objectType &&
        (!requestedId || policy.object_id === requestedId) &&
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
  const choices = new Map(owned.map((resource) => [resource.id, resource]));
  const ids = [...byId.keys()].filter((id) => !choices.has(id));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    for (const resource of await listResources(batch.map((id) => ["id", id]))) {
      if (batch.includes(resource.id) &&
        [...(byId.get(resource.id) ?? [])].some((owner) => neutronResourceOwnedByProject(resource, owner))) {
        choices.set(resource.id, resource);
      }
    }
  }
  return [...choices.values()];
}

export async function listPortSecurityGroupChoices(expected: NetworkSharingScope) {
  return listChoices(expected, "security_group");
}

export async function listQosPolicyChoices(expected: NetworkSharingScope, policyId?: string) {
  return listChoices(expected, "qos_policy", policyId);
}
