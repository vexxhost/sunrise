"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { extensionSupport } from "./capabilities";
import { NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, NEUTRON_REVISION_IF_MATCH_EXTENSION } from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { neutronResourceOwnedByProject } from "./neutron-access";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import type { SubnetPoolChoice } from "./neutron-subnet-pool-model";
import { guardSubnetPoolWrite, readSubnetPool, subnetPoolIdSchema, subnetPoolResponse, subnetPoolService } from "./neutron-subnet-pool-request";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const actionLabel = "change this subnet pool's default status";
const version = z.union([z.literal(4), z.literal(6)]);
const catalog = "/v2.0/subnetpools";
const listSchema = z.object({
  subnetpools: z.array(z.object({
    id: subnetPoolIdSchema, name: z.string().nullish(), project_id: z.string().nullish(), tenant_id: z.string().nullish(),
    ip_version: version, is_default: z.boolean(),
  })),
  subnetpools_links: z.unknown().optional(),
});
const inputSchema = z.strictObject({
  isDefault: z.boolean(), confirmation: z.string().min(1).max(255), revision: z.number().int().nonnegative().optional(),
});

type DefaultCheck = { isDefault: boolean; blocker: { ownedPool: { id: string; name: string | null } | null } | null };

function validation(scope: NetworkSharingScope, message: string) {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

async function guardDefaultChange(expected: NetworkSharingScope, poolId: string) {
  const guarded = await guardSubnetPoolWrite(expected, actionLabel, "admin");
  if (!guarded.ok) return guarded;
  const { scope, capabilities } = guarded;
  const extension = extensionSupport(capabilities, NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, "Default subnet pools");
  if (extension.status !== "supported") return { ok: false as const, result: mutationFailure({
    code: "service-unavailable", message: extension.message, retryable: extension.status === "unknown",
  }, scope) };
  const id = subnetPoolIdSchema.safeParse(poolId);
  if (!id.success) return { ok: false as const, result: validation(scope, "Select a valid subnet pool.") };
  return { ok: true as const, scope, capabilities, id: id.data };
}

async function readOwnedPool(scope: NetworkSharingScope, id: string) {
  const pool = await readSubnetPool(scope, id);
  if (!neutronResourceOwnedByProject(pool, scope.projectId)) throw new OpenStackRequestError(403, "Subnet pool belongs to another project");
  if (pool.is_default === undefined) throw new OpenStackPayloadError("Neutron did not report this subnet pool's default status");
  return { ...pool, is_default: pool.is_default };
}

async function readDefaultCheck(scope: NetworkSharingScope, pool: SubnetPoolChoice & { is_default: boolean }): Promise<DefaultCheck> {
  if (pool.is_default) return { isDefault: true, blocker: null };
  const query = new URLSearchParams({ is_default: "true", ip_version: String(pool.ip_version) });
  for (const field of ["id", "name", "project_id", "tenant_id", "is_default", "ip_version"]) query.append("fields", field);
  const pools = await readNeutronCatalogPages(catalog, query, async (pageQuery) => {
    const { subnetpools: rows, subnetpools_links: links } = listSchema.parse(await openstackRequest({
      ...subnetPoolService, regionId: scope.regionId, path: `${catalog}?${pageQuery}`, errorMode: "throw",
    }));
    return { rows, links };
  });
  // Use Neutron's admin catalog, not the project picker: a private pool in
  // another project can already occupy the region's default for this family.
  const current = pools.find((candidate) => candidate.is_default && candidate.ip_version === pool.ip_version);
  if (current?.id === pool.id) throw new OpenStackPayloadError("Subnet pool default status changed during the check");
  return { isDefault: false, blocker: current ? {
    ownedPool: neutronResourceOwnedByProject(current, scope.projectId) ? { id: current.id, name: current.name ?? null } : null,
  } : null };
}

function readFailure(error: unknown, scope: NetworkSharingScope) {
  unstable_rethrow(error);
  if (error instanceof OpenStackRequestError) return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
  return mutationFailure({ code: "service-error", message: "Could not verify the current subnet pool default. Refresh before trying again.", retryable: true }, scope);
}

export async function getSubnetPoolDefaultCheck(expected: NetworkSharingScope, poolId: string): Promise<MutationResult<DefaultCheck>> {
  const guarded = await guardDefaultChange(expected, poolId);
  if (!guarded.ok) return guarded.result;
  const { scope, id } = guarded;
  try {
    const pool = await readOwnedPool(scope, id);
    return mutationSuccess({ scope, data: await readDefaultCheck(scope, pool), message: "Subnet pool default checked." });
  } catch (error) {
    return readFailure(error, scope);
  }
}

export async function changeSubnetPoolDefault(expected: NetworkSharingScope, poolId: string, input: z.input<typeof inputSchema>): Promise<MutationResult<SubnetPoolChoice>> {
  const guarded = await guardDefaultChange(expected, poolId);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities, id } = guarded;
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return validation(scope, "Enter the pool name to confirm the default change.");
  const { isDefault, revision, confirmation } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, actionLabel)) => mutationFailure({
    ...error, message: "This subnet pool changed. Refresh before changing its default status.",
  }, scope);
  try {
    const pool = await readOwnedPool(scope, id);
    if (pool.is_default === isDefault || (revision !== undefined && revision !== pool.revision_number)) return conflict();
    if (confirmation !== (pool.name || pool.id)) return validation(scope, "Enter the current pool name or, if unnamed, its ID to confirm the change.");
    const check = await readDefaultCheck(scope, pool);
    if (check.blocker) return validation(scope, `An IPv${pool.ip_version} default pool already exists. Clear it before setting a different pool as default.`);

    const useRevision = revision !== undefined && extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const result = await executeOpenStackMutation({
      ...subnetPoolService, scope, actionLabel, method: "PUT", path: `${catalog}/${pool.id}`,
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      body: { subnetpool: { is_default: isDefault } },
      invalidates: ["/networking/subnet-pools", resourceDetailHref("subnet-pool", pool.id)],
      successMessage: isDefault ? `Default IPv${pool.ip_version} subnet pool set.` : `Default IPv${pool.ip_version} subnet pool cleared.`,
      transform: (payload) => {
        const { subnetpool } = subnetPoolResponse.parse(payload);
        if (subnetpool.id !== pool.id || subnetpool.ip_version !== pool.ip_version || subnetpool.is_default !== isDefault ||
          !neutronResourceOwnedByProject(subnetpool, scope.projectId)) throw new OpenStackPayloadError("Unexpected subnet pool ID, ownership, IP family, or default flag");
        return subnetpool;
      },
    });
    if (!result.ok && result.error.status === 412) return conflict(result.error);
    if (!result.ok && isDefault && (result.error.status === 400 || result.error.status === 409)) return mutationFailure({
      ...result.error,
      message: `Neutron did not set the default. Refresh and check whether an IPv${pool.ip_version} default pool already exists.`,
    }, scope);
    return result;
  } catch (error) {
    return readFailure(error, scope);
  }
}
