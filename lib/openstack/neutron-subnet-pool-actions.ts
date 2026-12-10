"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { extensionSupport, type OpenStackServiceCapabilities } from "./capabilities";
import {
  NEUTRON_ADDRESS_SCOPE_EXTENSION, NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, NEUTRON_REVISION_IF_MATCH_EXTENSION,
  NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION,
} from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { neutronResourceOwnedByProject } from "./neutron-access";
import type { AddressScopeChoice } from "./neutron-address-scope-model";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listAddressScopeChoices, listSubnetPoolChoices } from "./neutron-policy-resource-choices";
import { listVerifiedSubnetPoolShares } from "./neutron-rbac-sharing-actions";
import {
  poolLengthBoundsError, subnetPoolCreateSchema, subnetPoolDeleteSchema, subnetPoolDeletionBlockers, subnetPoolPrefixError, subnetPoolPrefixListSchema, subnetPoolPrefixRemovalError,
  subnetPoolPrefixRemovalSchema, subnetPoolScopeUpdateSchema, subnetPoolUpdateSchema,
  type CreateSubnetPoolInput, type DeleteSubnetPoolInput, type RemoveSubnetPoolPrefixInput, type SubnetPoolChoice, type SubnetPoolDeleteCheck,
  type UpdateSubnetPoolInput, type UpdateSubnetPoolScopeInput,
} from "./neutron-subnet-pool-model";
import { guardSubnetPoolWrite, readSubnetPool, subnetPoolIdSchema as idSchema, subnetPoolResponse as response, subnetPoolService as service } from "./neutron-subnet-pool-request";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

function validationFailure(scope: NetworkSharingScope, message: string) {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

function subnetPoolQuotaMatches(actual: number | null | undefined, requested: number | undefined) {
  return requested === undefined || actual === requested || (requested === 0 && actual === null);
}

export async function getProjectSubnetPool(scope: NetworkSharingScope, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw new OpenStackRequestError(404, "Subnet pool not found");
  const [choice] = await listSubnetPoolChoices(scope, id.data);
  if (choice?.id !== id.data) throw new OpenStackRequestError(404, "Subnet pool not visible to the active project");
  const pool = await readSubnetPool(scope, id.data);
  const owner = choice.project_id ?? choice.tenant_id;
  if (!owner || !neutronResourceOwnedByProject(choice, owner) || !neutronResourceOwnedByProject(pool, owner))
    throw new OpenStackPayloadError("Could not verify the subnet pool owner");
  return pool;
}

export async function createSubnetPool(expected: NetworkSharingScope, input: CreateSubnetPoolInput): Promise<MutationResult<SubnetPoolChoice>> {
  const actionLabel = "create a subnet pool";
  const guarded = await guardSubnetPoolWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const parsed = subnetPoolCreateSchema.safeParse(input);
  if (!parsed.success) return validationFailure(scope, parsed.error.issues[0]?.message ?? "Enter valid subnet pool settings.");

  const { name, description, ipVersion, prefixes, minimum, defaultLength, maximum, addressScopeId, defaultQuota } = parsed.data;
  if (addressScopeId) {
    try {
      const [addressScope] = await listAddressScopeChoices(scope, addressScopeId);
      if (addressScope?.id !== addressScopeId) return validationFailure(scope, "This address scope is no longer available to the active project.");
      if (addressScope.ip_version !== ipVersion) return validationFailure(scope, `Choose an IPv${ipVersion} address scope.`);
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof OpenStackRequestError)
        return mutationFailure(mutationErrorForStatus(error.status, "use this address scope"), scope);
      return mutationFailure({ code: "service-error", message: "Could not verify access to this address scope. Refresh and try again.", retryable: true }, scope);
    }
  }

  return executeOpenStackMutation({
    ...service, scope, actionLabel,
    path: "/v2.0/subnetpools", method: "POST",
    // Neutron infers the IP family from the prefixes and defaults to private and non-default.
    body: { subnetpool: {
      name, description, prefixes,
      min_prefixlen: minimum, default_prefixlen: defaultLength, max_prefixlen: maximum,
      ...(defaultQuota === undefined ? {} : { default_quota: defaultQuota }),
      ...(addressScopeId ? { address_scope_id: addressScopeId } : {}),
    } },
    invalidates: ["/networking/subnet-pools", "/networking/rbac-policies", ...(addressScopeId ? [resourceDetailHref("address-scope", addressScopeId)] : [])],
    successMessage: "Subnet pool created.",
    transform: (payload) => {
      const { subnetpool } = response.parse(payload);
      if (!neutronResourceOwnedByProject(subnetpool, scope.projectId) || subnetpool.shared || subnetpool.is_default ||
        subnetpool.ip_version !== ipVersion || (subnetpool.address_scope_id ?? null) !== (addressScopeId ?? null))
        throw new OpenStackPayloadError("Unexpected subnet pool ownership, access, or address scope");
      if (!subnetPoolQuotaMatches(subnetpool.default_quota, defaultQuota))
        throw new OpenStackPayloadError("Neutron did not confirm the requested prefix quota");
      return subnetpool;
    },
  });
}

export async function updateSubnetPool(expected: NetworkSharingScope, rawId: string, input: UpdateSubnetPoolInput): Promise<MutationResult<SubnetPoolChoice>> {
  const actionLabel = "edit this subnet pool";
  const guarded = await guardSubnetPoolWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const id = idSchema.safeParse(rawId);
  const parsed = subnetPoolUpdateSchema.safeParse(input);
  if (!id.success || !parsed.success) return validationFailure(scope, "Enter valid subnet pool changes.");
  const { changes, revision, previousQuota } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, actionLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed while you were editing it. Refresh before saving again.",
  }, scope);

  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    if (revision !== undefined && pool.revision_number !== undefined && revision !== pool.revision_number) return conflict();
    if (changes.defaultQuota !== undefined && previousQuota !== pool.default_quota) return conflict();
    const boundsError = poolLengthBoundsError({
      minimum: changes.minimum ?? pool.min_prefixlen,
      defaultLength: changes.defaultLength ?? pool.default_prefixlen,
      maximum: changes.maximum ?? pool.max_prefixlen,
    }, pool.ip_version);
    if (boundsError) return validationFailure(scope, boundsError);

    const useRevision = revision !== undefined && revision === pool.revision_number &&
      extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel, path: `/v2.0/subnetpools/${pool.id}`, method: "PUT",
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      body: { subnetpool: {
        ...(changes.name !== undefined ? { name: changes.name } : {}),
        ...(changes.description !== undefined ? { description: changes.description } : {}),
        ...(changes.minimum !== undefined ? { min_prefixlen: changes.minimum } : {}),
        ...(changes.defaultLength !== undefined ? { default_prefixlen: changes.defaultLength } : {}),
        ...(changes.maximum !== undefined ? { max_prefixlen: changes.maximum } : {}),
        ...(changes.defaultQuota !== undefined ? { default_quota: changes.defaultQuota } : {}),
      } },
      invalidates: ["/networking/subnet-pools", `/networking/subnet-pools/${pool.id}`, "/networking/rbac-policies"],
      successMessage: "Subnet pool updated.",
      transform: (payload) => {
        const { subnetpool } = response.parse(payload);
        if (subnetpool.id !== pool.id || !neutronResourceOwnedByProject(subnetpool, scope.projectId))
          throw new OpenStackPayloadError("Unexpected subnet pool ID or ownership");
        if (!subnetPoolQuotaMatches(subnetpool.default_quota, changes.defaultQuota))
          throw new OpenStackPayloadError("Neutron did not confirm the requested prefix quota");
        return subnetpool;
      },
    });
    return !result.ok && result.error.status === 412 ? conflict(result.error) : result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError)
      return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({ code: "service-error", message: "Could not verify the subnet pool. Refresh before retrying.", retryable: true }, scope);
  }
}

export async function addSubnetPoolPrefixes(expected: NetworkSharingScope, rawId: string, prefixes: string[]): Promise<MutationResult<{ changed: boolean }>> {
  const actionLabel = "add prefixes to this subnet pool";
  const guarded = await guardSubnetPoolWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION, "Adding subnet pool prefixes");
  if (support.status !== "supported")
    return mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope);
  const id = idSchema.safeParse(rawId);
  const parsed = subnetPoolPrefixListSchema.safeParse(prefixes);
  if (!id.success || !parsed.success) return validationFailure(scope, "Enter between 1 and 64 valid pool prefixes.");

  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    for (const [index, prefix] of parsed.data.entries()) {
      const error = subnetPoolPrefixError(prefix, pool.ip_version);
      if (error) return validationFailure(scope, `Prefix ${index + 1}: ${error}`);
    }
    const previousPrefixes = new Set(pool.prefixes);
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel, method: "PUT", path: `/v2.0/subnetpools/${pool.id}/add_prefixes`,
      body: { prefixes: [...new Set(parsed.data)] },
      invalidates: ["/networking/subnet-pools", `/networking/subnet-pools/${pool.id}`],
      successMessage: "Subnet pool prefixes saved.",
      transform: (payload) => {
        const { prefixes } = z.object({ prefixes: z.array(z.string()).min(1) }).parse(payload);
        const currentPrefixes = new Set(prefixes);
        return { changed: currentPrefixes.size !== previousPrefixes.size || prefixes.some((prefix) => !previousPrefixes.has(prefix)) };
      },
    });
    return result.ok && !result.data.changed
      ? { ...result, message: "No address space was added. The pool already covers the submitted CIDRs." }
      : result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError)
      return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({ code: "service-error", message: "Could not verify the subnet pool. Refresh before retrying.", retryable: true }, scope);
  }
}

export async function removeSubnetPoolPrefix(expected: NetworkSharingScope, rawId: string, input: RemoveSubnetPoolPrefixInput): Promise<MutationResult<{ changed: boolean }>> {
  const actionLabel = "remove a prefix from this subnet pool";
  const guarded = await guardSubnetPoolWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION, "Removing subnet pool prefixes");
  if (support.status !== "supported")
    return mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope);
  const id = idSchema.safeParse(rawId);
  const parsed = subnetPoolPrefixRemovalSchema.safeParse(input);
  if (!id.success || !parsed.success) return validationFailure(scope, "Enter a valid pool prefix to remove.");
  const { prefix, revision } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, actionLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed. Refresh before removing a prefix.",
  }, scope);

  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    if (revision !== undefined && revision !== pool.revision_number) return conflict();
    const prefixError = subnetPoolPrefixRemovalError(prefix, pool);
    if (prefixError) return validationFailure(scope, prefixError);

    if (pool.shared !== false) return validationFailure(scope, "Prefixes can only be removed from a verified private pool.");
    try {
      const { shares, sharedWithAll } = await listVerifiedSubnetPoolShares(scope, pool.id);
      if (sharedWithAll || shares.length) return validationFailure(scope, "Prefixes cannot be removed from a pool shared with other projects.");
    } catch (error) {
      unstable_rethrow(error);
      return mutationFailure({ code: "service-unavailable", message: "Could not verify this pool's sharing grants. Check its sharing settings and try again.", retryable: true }, scope);
    }

    const useRevision = revision !== undefined && extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const previous = new Set(pool.prefixes);
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel, method: "PUT", path: `/v2.0/subnetpools/${pool.id}/remove_prefixes`,
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      body: { prefixes: [prefix] },
      invalidates: ["/networking/subnet-pools", resourceDetailHref("subnet-pool", pool.id)],
      successMessage: "Subnet pool prefix removed.",
      transform: (payload) => {
        const { prefixes } = z.object({ prefixes: z.array(z.string().min(1)).min(1) }).parse(payload);
        const current = new Set(prefixes);
        return { changed: current.size !== previous.size || prefixes.some((value) => !previous.has(value)) };
      },
    });
    if (!result.ok && result.error.status === 412) return conflict(result.error);
    if (!result.ok && (result.error.status === 400 || result.error.status === 409)) return mutationFailure({
      ...result.error,
      message: "Neutron rejected the removal. The range must not overlap any existing subnet allocated from this pool.",
    }, scope);
    return result.ok && !result.data.changed ? { ...result, message: "No address space was removed. Refresh to see the current prefixes." } : result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({ code: "service-error", message: "Could not verify the subnet pool. Refresh before retrying.", retryable: true }, scope);
  }
}

const changeScopeLabel = "change this subnet pool's address scope";

async function guardSubnetPoolScopeChange(expected: NetworkSharingScope, rawId: string) {
  const guarded = await guardSubnetPoolWrite(expected, changeScopeLabel);
  if (!guarded.ok) return guarded;
  const { scope, capabilities } = guarded;
  const fail = (result: ReturnType<typeof mutationFailure>) => ({ ok: false as const, result });
  const unavailable = (message: string) => fail(mutationFailure({ code: "service-unavailable", message, retryable: true }, scope));
  const support = extensionSupport(capabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes");
  if (support.status !== "supported") return fail(mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope));
  const id = idSchema.safeParse(rawId);
  if (!id.success) return fail(validationFailure(scope, "Select a valid subnet pool."));

  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return fail(mutationFailure(mutationErrorForStatus(403, changeScopeLabel), scope));
    if (pool.address_scope_id === undefined || pool.shared === undefined) return unavailable("Neutron did not report this pool's scope or sharing state.");
    const shared = () => fail(validationFailure(scope, "Sunrise does not change the address scope of a pool that is shared with other projects."));
    if (pool.shared) return shared();
    try {
      const { shares, sharedWithAll } = await listVerifiedSubnetPoolShares(scope, pool.id);
      if (sharedWithAll || shares.length) return shared();
    } catch (error) {
      unstable_rethrow(error);
      return unavailable("Could not verify this pool's sharing grants. Check its sharing settings and try again.");
    }
    if (pool.address_scope_id !== null) {
      const [current] = await listAddressScopeChoices(scope, pool.address_scope_id);
      if (current?.id !== pool.address_scope_id || !neutronResourceOwnedByProject(current, scope.projectId))
        return fail(validationFailure(scope, "The active project must own the pool's current address scope before it can change or remove it."));
    }
    return { ok: true as const, scope, capabilities, pool, previousScopeId: pool.address_scope_id };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) return fail(mutationFailure(mutationErrorForStatus(error.status, changeScopeLabel), scope));
    return unavailable("Could not verify the subnet pool or its current address scope. Refresh before retrying.");
  }
}

export async function getSubnetPoolScopeChoices(expected: NetworkSharingScope, poolId: string): Promise<MutationResult<AddressScopeChoice[]>> {
  const guarded = await guardSubnetPoolScopeChange(expected, poolId);
  if (!guarded.ok) return guarded.result;
  const { scope, pool } = guarded;
  try {
    const choices = (await listAddressScopeChoices(scope)).filter((choice) =>
      choice.ip_version === pool.ip_version && neutronResourceOwnedByProject(choice, scope.projectId));
    return mutationSuccess({ scope, data: choices, message: "Address scopes loaded." });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure({ code: "service-error", message: "Could not load eligible address scopes. Refresh before retrying.", retryable: true }, scope);
  }
}

const poolSubnet = z.object({ id: idSchema, network_id: idSchema, subnetpool_id: z.string().toLowerCase().nullable(), ip_version: z.union([z.literal(4), z.literal(6)]) });
const allocatedSubnet = poolSubnet.extend({ name: z.string().nullish(), cidr: z.string().min(1), project_id: z.string().nullish(), tenant_id: z.string().nullish() });
const networkList = z.object({ networks: z.array(z.object({ id: idSchema, subnets: z.array(idSchema) })), networks_links: z.unknown().optional() });

const subnetFields = ["id", "network_id", "subnetpool_id", "ip_version"];
const allocationFields = [...subnetFields, "name", "cidr", "project_id", "tenant_id"];

async function listSubnetsForPool<Row extends { id: string }>(
  scope: NetworkSharingScope, schema: z.ZodType<Row>, fields: string[], filters: [string, string][],
) {
  const path = "/v2.0/subnets";
  const query = new URLSearchParams([...fields.map((field): [string, string] => ["fields", field]), ...filters]);
  const listSchema = z.object({ subnets: z.array(schema), subnets_links: z.unknown().optional() });
  return readNeutronCatalogPages(path, query, async (pageQuery) => {
    const { subnets: rows, subnets_links: links } = listSchema.parse(await openstackRequest({
      ...service, regionId: scope.regionId, path: `${path}?${pageQuery}`, errorMode: "throw",
    }));
    return { rows, links };
  });
}

export type SubnetPoolAllocation = {
  id: string;
  name: string | null;
  cidr: string;
  networkId: string;
  networkName: string | null;
};

async function subnetAllocationNetworkNames(scope: NetworkSharingScope, networkIds: string[]) {
  const path = "/v2.0/networks";
  const schema = z.object({
    networks: z.array(z.object({ id: idSchema, name: z.string().nullish() })),
    networks_links: z.unknown().optional(),
  });
  const names = new Map<string, string>();
  for (let offset = 0; offset < networkIds.length; offset += 50) {
    const batch = new Set(networkIds.slice(offset, offset + 50));
    const query = new URLSearchParams([["fields", "id"], ["fields", "name"]]);
    for (const id of batch) query.append("id", id);
    try {
      const networks = await readNeutronCatalogPages(path, query, async (pageQuery) => {
        const { networks: rows, networks_links: links } = schema.parse(await openstackRequest({
          ...service, regionId: scope.regionId, path: `${path}?${pageQuery}`, errorMode: "throw",
        }));
        return { rows, links };
      });
      for (const { id, name } of networks) {
        if (batch.has(id) && name) names.set(id, name);
      }
    } catch (error) {
      unstable_rethrow(error);
      // Allocations remain useful even if Neutron cannot resolve a network name.
    }
  }
  return names;
}

export async function listProjectSubnetPoolAllocations(expected: NetworkSharingScope, poolId: string): Promise<SubnetPoolAllocation[]> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId) throw new Error("No active Neutron region.");
  const scope = { projectId, regionId };
  const pool = await getProjectSubnetPool(scope, poolId);
  const allocations = await listSubnetsForPool(scope, allocatedSubnet, allocationFields, [
    ["subnetpool_id", pool.id], ["project_id", projectId],
  ]);
  const owned = new Map(allocations
    .filter((subnet) => subnet.subnetpool_id === pool.id && subnet.ip_version === pool.ip_version &&
      neutronResourceOwnedByProject(subnet, projectId))
    .map((subnet) => [subnet.id, subnet]));
  const networkIds = [...new Set([...owned.values()].map(({ network_id }) => network_id))];
  const networkNames = await subnetAllocationNetworkNames(scope, networkIds);
  return Array.from(owned.values(), ({ id, name, cidr, network_id }) => ({
    id, name: name ?? null, cidr, networkId: network_id, networkName: networkNames.get(network_id) ?? null,
  }));
}

async function canDetachScopeFromPool(scope: NetworkSharingScope, pool: SubnetPoolChoice) {
  const read = (path: string, query: URLSearchParams) => openstackRequest({
    ...service, regionId: scope.regionId, path: `${path}?${query}`, errorMode: "throw",
  });
  const subnets = (filters: [string, string][]) => listSubnetsForPool(scope, poolSubnet, subnetFields, filters);
  const allocated = (await subnets([["subnetpool_id", pool.id]])).filter((subnet) => subnet.subnetpool_id === pool.id);
  const networkIds = [...new Set(allocated.map((subnet) => subnet.network_id))];

  // Neutron skips scope affinity validation for a null destination. Verify that
  // every same-family subnet on the affected networks belongs to this pool.
  for (let offset = 0; offset < networkIds.length; offset += 50) {
    const batch = networkIds.slice(offset, offset + 50);
    const query = new URLSearchParams([["fields", "id"], ["fields", "subnets"], ...batch.map((id): [string, string] => ["id", id])]);
    const [networks, neighbors] = await Promise.all([
      readNeutronCatalogPages("/v2.0/networks", query, async (pageQuery) => {
        const { networks: rows, networks_links: links } = networkList.parse(await read("/v2.0/networks", pageQuery));
        return { rows, links };
      }),
      subnets(batch.map((id) => ["network_id", id])),
    ]);
    const networksById = new Map(networks.map((network) => [network.id, network]));
    const subnetsById = new Map(neighbors.map((subnet) => [subnet.id, subnet]));
    const batchIds = new Set(batch);
    if (neighbors.some((subnet) => batchIds.has(subnet.network_id) && subnet.ip_version === pool.ip_version && subnet.subnetpool_id !== pool.id)) return false;
    for (const id of batch) {
      const network = networksById.get(id);
      if (!network) throw new OpenStackPayloadError("Affected network is not visible");
      for (const subnetId of network.subnets) {
        const subnet = subnetsById.get(subnetId);
        if (subnet?.network_id !== id) throw new OpenStackPayloadError("Affected subnet is not visible");
      }
    }
  }
  return true;
}

async function subnetPoolDeleteCheck(scope: NetworkSharingScope, capabilities: OpenStackServiceCapabilities, pool: SubnetPoolChoice): Promise<SubnetPoolDeleteCheck> {
  const defaultsSupported = extensionSupport(capabilities, NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, "Default subnet pools").status === "supported";
  if (pool.shared === undefined || (defaultsSupported && pool.is_default === undefined))
    throw new OpenStackPayloadError("Missing subnet pool default or sharing state");
  const [allocations, grants] = await Promise.all([
    listSubnetsForPool(scope, allocatedSubnet, allocationFields, [["subnetpool_id", pool.id]]),
    pool.shared ? null : listVerifiedSubnetPoolShares(scope, pool.id),
  ]);
  const allocated = new Map(allocations.filter((subnet) => subnet.subnetpool_id === pool.id).map((subnet) => [subnet.id, subnet]));
  const owned = [...allocated.values()].filter((subnet) => neutronResourceOwnedByProject(subnet, scope.projectId));
  return {
    isDefault: pool.is_default === true,
    shared: pool.shared || Boolean(grants?.sharedWithAll || grants?.shares.length),
    ownedSubnetCount: owned.length,
    hasOtherSubnets: allocated.size > owned.length,
    subnets: owned.slice(0, 5).map(({ id, network_id, name, cidr }) => ({ id, networkId: network_id, name: name ?? null, cidr })),
  };
}

const deletePoolLabel = "delete this subnet pool";

function subnetPoolDeleteFailure(error: unknown, scope: NetworkSharingScope) {
  unstable_rethrow(error);
  return mutationFailure({ code: "service-error", message: "Could not verify this pool's dependencies. Refresh and try again.", retryable: true }, scope);
}

export async function getSubnetPoolDeleteCheck(expected: NetworkSharingScope, rawId: string): Promise<MutationResult<SubnetPoolDeleteCheck>> {
  const guarded = await guardSubnetPoolWrite(expected, deletePoolLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const id = idSchema.safeParse(rawId);
  if (!id.success) return validationFailure(scope, "Select a valid subnet pool.");
  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, deletePoolLabel), scope);
    const check = await subnetPoolDeleteCheck(scope, capabilities, pool);
    return mutationSuccess({ scope, data: check, message: "Subnet pool dependencies checked." });
  } catch (error) {
    return subnetPoolDeleteFailure(error, scope);
  }
}

export async function deleteSubnetPool(expected: NetworkSharingScope, rawId: string, input: DeleteSubnetPoolInput): Promise<MutationResult<null>> {
  const guarded = await guardSubnetPoolWrite(expected, deletePoolLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const id = idSchema.safeParse(rawId);
  const parsed = subnetPoolDeleteSchema.safeParse(input);
  if (!id.success || !parsed.success) return validationFailure(scope, "Enter the subnet pool name to confirm deletion.");
  const { confirmation, revision } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, deletePoolLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed. Refresh before deleting it.",
  }, scope);
  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, deletePoolLabel), scope);
    if (revision !== undefined && revision !== pool.revision_number) return conflict();
    if (confirmation !== (pool.name || pool.id)) return validationFailure(scope, "Enter the current pool name or, if unnamed, its ID to confirm deletion.");
    const blockers = subnetPoolDeletionBlockers(await subnetPoolDeleteCheck(scope, capabilities, pool));
    if (blockers.length) return validationFailure(scope, blockers.join(" "));

    const useRevision = revision !== undefined && extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel: deletePoolLabel, method: "DELETE", path: `/v2.0/subnetpools/${pool.id}`,
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      invalidates: ["/networking/subnet-pools", resourceDetailHref("subnet-pool", pool.id), "/networking/rbac-policies",
        ...(pool.address_scope_id ? [resourceDetailHref("address-scope", pool.address_scope_id)] : [])],
      successMessage: "Subnet pool deleted.",
    });
    if (!result.ok && result.error.status === 412) return conflict(result.error);
    if (!result.ok && (result.error.status === 400 || result.error.status === 409)) return mutationFailure({
      ...result.error,
      message: "Neutron rejected deletion. Check whether a subnet was allocated while this dialog was open.",
    }, scope);
    return result;
  } catch (error) {
    return subnetPoolDeleteFailure(error, scope);
  }
}

export async function updateSubnetPoolAddressScope(expected: NetworkSharingScope, poolId: string, input: UpdateSubnetPoolScopeInput): Promise<MutationResult<SubnetPoolChoice>> {
  const parsed = subnetPoolScopeUpdateSchema.safeParse(input);
  if (!parsed.success) return validationFailure(expected, "Select an address scope or choose no scope, then confirm the routing impact.");
  const guarded = await guardSubnetPoolScopeChange(expected, poolId);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities, pool, previousScopeId } = guarded;
  const { addressScopeId, revision } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, changeScopeLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed while you were editing its scope. Refresh before trying again.",
  }, scope);
  if (parsed.data.previousScopeId !== previousScopeId || (revision !== undefined && pool.revision_number !== undefined && revision !== pool.revision_number)) return conflict();
  if (addressScopeId === previousScopeId) return validationFailure(scope, "Choose a different address scope.");

  try {
    if (addressScopeId !== null) {
      const [target] = await listAddressScopeChoices(scope, addressScopeId);
      if (target?.id !== addressScopeId || !neutronResourceOwnedByProject(target, scope.projectId))
        return validationFailure(scope, "Choose an address scope owned by the active project.");
      if (target.ip_version !== pool.ip_version) return validationFailure(scope, `Choose an IPv${pool.ip_version} address scope.`);
    } else {
      try {
        if (!await canDetachScopeFromPool(scope, pool))
          return validationFailure(scope, `Cannot remove the scope while an affected network also has IPv${pool.ip_version} subnets outside this pool.`);
      } catch (error) {
        unstable_rethrow(error);
        return mutationFailure({ code: "service-error", message: "Could not verify the affected subnets before removing this address scope.", retryable: true }, scope);
      }
    }
    const useRevision = revision !== undefined && revision === pool.revision_number &&
      extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const scopePaths = [previousScopeId, addressScopeId].flatMap((id) => id ? [resourceDetailHref("address-scope", id)] : []);
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel: changeScopeLabel, method: "PUT", path: `/v2.0/subnetpools/${pool.id}`,
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      body: { subnetpool: { address_scope_id: addressScopeId } },
      invalidates: ["/networking/subnet-pools", resourceDetailHref("subnet-pool", pool.id), "/networking/address-scopes", "/networking/networks", ...scopePaths],
      successMessage: addressScopeId === null ? "Address scope removed from the subnet pool." : "Subnet pool address scope updated.",
      transform: (payload) => {
        const { subnetpool } = response.parse(payload);
        if (subnetpool.id !== pool.id || !neutronResourceOwnedByProject(subnetpool, scope.projectId) ||
          subnetpool.ip_version !== pool.ip_version || subnetpool.address_scope_id !== addressScopeId)
          throw new OpenStackPayloadError("Unexpected subnet pool ID, ownership, IP family, or address scope");
        return subnetpool;
      },
    });
    if (!result.ok && result.error.status === 412) return conflict(result.error);
    if (!result.ok && [400, 409].some((status) => status === result.error.status)) return mutationFailure({
      ...result.error,
      message: "Neutron rejected the scope change. Check for overlapping prefixes and ensure affected networks can keep all subnets of this IP family in a single address scope.",
    }, scope);
    return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) return mutationFailure(mutationErrorForStatus(error.status, changeScopeLabel), scope);
    return mutationFailure({ code: "service-error", message: "Could not verify the destination address scope. Refresh before retrying.", retryable: true }, scope);
  }
}
