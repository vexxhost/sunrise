"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { neutronCatalogNextMarker } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import type {
  NeutronRbacInventory,
  NeutronRbacPolicy,
} from "./neutron-rbac-inventory";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const policyPath = "/v2.0/rbac-policies";
const pageBudget = 25;
const resourceLookupLimit = 50;
const id = z.uuid().toLowerCase();
const projectIdField = z.string().trim().min(1).max(255).nullish();
const policySchema = z.object({
  id,
  object_id: id,
  object_type: z.string().min(1).max(255),
  action: z.string().min(1).max(255),
  project_id: projectIdField,
  tenant_id: projectIdField,
  target_project: projectIdField,
  target_tenant: projectIdField,
});
const pageSchema = z.object({
  rbac_policies: z.array(policySchema),
  rbac_policies_links: z.unknown().optional(),
});
const resourceSchema = z.array(z.object({ id, name: z.string().nullish() }));

const resources = [
  { type: "network", path: "/v2.0/networks", key: "networks" },
  {
    type: "security_group",
    path: "/v2.0/security-groups",
    key: "security_groups",
  },
  {
    type: "address_group",
    path: "/v2.0/address-groups",
    key: "address_groups",
  },
  {
    type: "address_scope",
    path: "/v2.0/address-scopes",
    key: "address_scopes",
  },
  { type: "subnetpool", path: "/v2.0/subnetpools", key: "subnetpools" },
  { type: "qos_policy", path: "/v2.0/qos/policies", key: "policies" },
] as const;

function read(regionId: string, path: string, query: URLSearchParams) {
  return openstackRequest({
    regionId,
    serviceName: "neutron",
    serviceType: "network",
    path: `${path}?${query}`,
    errorMode: "throw",
  });
}

async function readPolicies(regionId: string, filter: Record<string, string>) {
  // Neutron's RBAC controller can reject explicit pagination or sorting.
  const query = new URLSearchParams(filter);
  const records = new Map<string, z.infer<typeof policySchema>>();
  const seenMarkers = new Set<string>();
  for (let pageIndex = 0; pageIndex < pageBudget; pageIndex++) {
    const page = pageSchema.parse(await read(regionId, policyPath, query));
    for (const policy of page.rbac_policies) records.set(policy.id, policy);
    const marker = neutronCatalogNextMarker(
      page.rbac_policies_links,
      policyPath,
      page.rbac_policies.at(-1)?.id,
    );
    if (!marker) return [...records.values()];
    if (seenMarkers.has(marker))
      throw new Error("Repeated Neutron RBAC page marker");
    seenMarkers.add(marker);
    query.set("marker", marker);
  }
  throw new Error("Neutron RBAC inventory exceeded its page budget");
}

function normalizePolicy(
  policy: z.infer<typeof policySchema>,
  activeProject: string,
): NeutronRbacPolicy | null {
  const normalize = normalizeMutationProjectId;
  const owner = policy.project_id ?? policy.tenant_id ?? null;
  const target = policy.target_project ?? policy.target_tenant;
  if (
    !target ||
    (policy.project_id &&
      policy.tenant_id &&
      normalize(policy.project_id) !== normalize(policy.tenant_id)) ||
    (policy.target_project &&
      policy.target_tenant &&
      normalize(policy.target_project) !== normalize(policy.target_tenant))
  )
    return null;

  const owned = normalize(owner) === activeProject;
  if (!owned && target !== "*" && normalize(target) !== activeProject)
    return null;

  return {
    id: policy.id,
    objectId: policy.object_id,
    objectType: policy.object_type.replaceAll("-", "_"),
    action: policy.action,
    ownerProjectId: owner,
    targetProjectId: target,
    direction: owned
      ? "Outgoing"
      : target === "*"
        ? "All-project grant"
        : "Incoming",
    resource: null,
  };
}

async function resolveNames(regionId: string, policies: NeutronRbacPolicy[]) {
  await Promise.all(
    resources.map(async ({ type, path, key }) => {
      const matches = policies.filter((policy) => policy.objectType === type);
      const ids = [...new Set(matches.map(({ objectId }) => objectId))].slice(
        0,
        resourceLookupLimit,
      );
      if (!ids.length) return;
      const query = new URLSearchParams();
      for (const field of ["id", "name"]) query.append("fields", field);
      for (const id of ids) query.append("id", id);
      try {
        const body = await read(regionId, path, query);
        const { [key]: data } = z.record(z.string(), z.unknown()).parse(body);
        const requested = new Set(ids);
        const names = new Map(
          resourceSchema
            .parse(data)
            .filter(({ id }) => requested.has(id))
            .map(({ id, name }) => [id, { name: name?.trim() || null }]),
        );
        for (const policy of matches)
          policy.resource = names.get(policy.objectId) ?? null;
      } catch (error) {
        unstable_rethrow(error);
        // Resource names are optional; the RBAC rows remain useful with their IDs.
      }
    }),
  );
}

export async function listNeutronRbacInventory(
  expected: NetworkSharingScope,
): Promise<NeutronRbacInventory> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok)
    return {
      ok: false,
      message: guarded.result.error.message,
      retryable: guarded.result.error.retryable,
    };
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    return {
      ok: false,
      message: "Networking is unavailable in this region.",
      retryable: false,
    };
  }

  try {
    const [owned, incoming, allProjects] = await Promise.all([
      readPolicies(regionId, { project_id: projectId }),
      readPolicies(regionId, { target_tenant: projectId }),
      readPolicies(regionId, { target_tenant: "*" }),
    ]);
    const activeProject = normalizeMutationProjectId(projectId);
    const policiesById = new Map<string, NeutronRbacPolicy>();
    for (const row of [...owned, ...incoming, ...allProjects]) {
      const policy = normalizePolicy(row, activeProject);
      if (policy) policiesById.set(policy.id, policy);
    }
    const policies = [...policiesById.values()];
    await resolveNames(regionId, policies);
    return { ok: true, policies };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      if (error.status === 403)
        return {
          ok: false,
          message: "You do not have permission to list Neutron RBAC policies.",
          retryable: false,
        };
      if (error.status === 404)
        return {
          ok: false,
          message: "Neutron RBAC policies are unavailable in this region.",
          retryable: false,
        };
    }
    return {
      ok: false,
      message:
        "Could not load the complete RBAC policy inventory from Neutron.",
      retryable: true,
    };
  }
}
