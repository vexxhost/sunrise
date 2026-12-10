"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationErrorForStatus, mutationFailure, type MutationResult } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { extensionSupport } from "./capabilities";
import {
  discoverNetworkCapabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, NEUTRON_SUBNET_ALLOCATION_EXTENSION, NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION,
} from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "./neutron-access";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listAddressScopeChoices, listSubnetPoolChoices } from "./neutron-policy-resource-choices";
import {
  poolLengthBoundsError, subnetPoolCreateSchema, subnetPoolPrefixError, subnetPoolPrefixListSchema, subnetPoolSchema, subnetPoolUpdateSchema,
  type CreateSubnetPoolInput, type SubnetPoolChoice, type UpdateSubnetPoolInput,
} from "./neutron-subnet-pool-model";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const response = z.object({ subnetpool: subnetPoolSchema });
const idSchema = z.uuid().toLowerCase();
const service = { serviceName: "neutron", serviceType: "network" } as const;

async function guardSubnetPoolWrite(expected: NetworkSharingScope, actionLabel: string) {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded;
  const { projectId, regionId } = guarded.context.scope;
  const fail = (status: 403 | 404) => ({ ok: false as const, result: mutationFailure(mutationErrorForStatus(status, actionLabel), guarded.context.scope) });
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId))
    return fail(404);
  const scope = { projectId, regionId };
  const { keystoneProjectRoles } = await getSession();
  if (!hasNeutronNetworkSharingRole(keystoneProjectRoles)) return fail(403);
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  if (support.status !== "supported")
    return { ok: false as const, result: mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope) };
  return { ok: true as const, scope, capabilities };
}

function validationFailure(scope: NetworkSharingScope, message: string) {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

async function readSubnetPool(scope: NetworkSharingScope, id: string) {
  const { subnetpool } = response.parse(await openstackRequest({
    ...service, regionId: scope.regionId, path: `/v2.0/subnetpools/${id}`, errorMode: "throw",
  }));
  if (subnetpool.id !== id) throw new OpenStackPayloadError("Unexpected subnet pool ID");
  return subnetpool;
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

  const { name, description, ipVersion, prefixes, minimum, defaultLength, maximum, addressScopeId } = parsed.data;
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
      ...(addressScopeId ? { address_scope_id: addressScopeId } : {}),
    } },
    invalidates: ["/networking/subnet-pools", "/networking/rbac-policies", ...(addressScopeId ? [resourceDetailHref("address-scope", addressScopeId)] : [])],
    successMessage: "Subnet pool created.",
    transform: (payload) => {
      const { subnetpool } = response.parse(payload);
      if (!neutronResourceOwnedByProject(subnetpool, scope.projectId) || subnetpool.shared || subnetpool.is_default ||
        subnetpool.ip_version !== ipVersion || (subnetpool.address_scope_id ?? null) !== (addressScopeId ?? null))
        throw new OpenStackPayloadError("Unexpected subnet pool ownership, access, or address scope");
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
  const { changes, revision } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, actionLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed while you were editing it. Refresh before saving again.",
  }, scope);

  try {
    const pool = await readSubnetPool(scope, id.data);
    if (!neutronResourceOwnedByProject(pool, scope.projectId)) return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    if (revision !== undefined && pool.revision_number !== undefined && revision !== pool.revision_number) return conflict();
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
      } },
      invalidates: ["/networking/subnet-pools", `/networking/subnet-pools/${pool.id}`, "/networking/rbac-policies"],
      successMessage: "Subnet pool updated.",
      transform: (payload) => {
        const { subnetpool } = response.parse(payload);
        if (subnetpool.id !== pool.id || !neutronResourceOwnedByProject(subnetpool, scope.projectId))
          throw new OpenStackPayloadError("Unexpected subnet pool ID or ownership");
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
