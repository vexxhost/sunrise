"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationErrorForStatus, mutationFailure, type MutationResult } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { extensionSupport } from "./capabilities";
import { discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION } from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "./neutron-access";
import { addressScopeCreateSchema, addressScopeIdSchema, addressScopeRenameSchema, addressScopeSchema, type AddressScopeChoice, type CreateAddressScopeInput } from "./neutron-address-scope-model";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listAddressScopeChoices } from "./neutron-policy-resource-choices";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceName: "neutron", serviceType: "network" } as const;
const endpoint = "/v2.0/address-scopes";
const catalog = "/networking/address-scopes";
const response = z.object({ address_scope: addressScopeSchema });
const networkScopeFields = z.object({
  id: z.uuid().toLowerCase(),
  name: z.string().nullish(),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
  ipv4_address_scope: addressScopeIdSchema.nullish(),
  ipv6_address_scope: addressScopeIdSchema.nullish(),
});
const networksResponse = z.object({ networks: z.array(networkScopeFields), networks_links: z.unknown().optional() });
const networkScopeIds = z.array(networkScopeFields.shape.id).max(500);

export type AddressScopeNetwork = { id: string; name: string | null };
export type NetworkAddressScopeReference = Pick<z.output<typeof networkScopeFields>, "id" | "ipv4_address_scope" | "ipv6_address_scope">;

async function requireNetworkingScope(expected: NetworkSharingScope): Promise<NetworkSharingScope> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId))
    throw new OpenStackRequestError(404, "Networking is unavailable");
  return { projectId, regionId };
}

function readNetworkScopeRows(regionId: string, query: URLSearchParams) {
  const path = "/v2.0/networks";
  return readNeutronCatalogPages(path, query, async (pageQuery) => {
    const { networks: rows, networks_links: links } = networksResponse.parse(await openstackRequest({
      ...service, regionId, path: `${path}?${pageQuery}`, errorMode: "throw",
    }));
    return { rows, links };
  });
}

export async function listNetworkAddressScopeReferences(expected: NetworkSharingScope, networkIds: string[]): Promise<NetworkAddressScopeReference[]> {
  const { regionId } = await requireNetworkingScope(expected);
  const ids = [...new Set(networkScopeIds.parse(networkIds))];
  if (!ids.length) return [];
  const support = extensionSupport(await discoverNetworkCapabilities(regionId), NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes");
  if (support.status !== "supported") return [];

  const networks = new Map<string, NetworkAddressScopeReference>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = new Set(ids.slice(offset, offset + 50));
    const query = new URLSearchParams();
    for (const field of ["id", "ipv4_address_scope", "ipv6_address_scope"]) query.append("fields", field);
    for (const id of batch) query.append("id", id);
    for (const { id, ipv4_address_scope, ipv6_address_scope } of await readNetworkScopeRows(regionId, query)) {
      if (batch.has(id)) networks.set(id, { id, ipv4_address_scope, ipv6_address_scope });
    }
  }
  return [...networks.values()];
}

export async function listProjectAddressScopeNetworks(expected: NetworkSharingScope, rawId: string): Promise<{
  networks: AddressScopeNetwork[];
  incomplete: boolean;
}> {
  const { projectId, regionId } = await requireNetworkingScope(expected);
  const id = addressScopeIdSchema.safeParse(rawId);
  if (!id.success) throw new OpenStackRequestError(404, "Address scope not found");
  const [resource] = await listAddressScopeChoices({ projectId, regionId }, id.data);
  if (resource?.id !== id.data) throw new OpenStackRequestError(404, "Address scope not visible to the active project");

  const scopeField = resource.ip_version === 4 ? "ipv4_address_scope" : "ipv6_address_scope";
  // Neutron projects the effective scope but does not support filtering networks by it.
  const query = new URLSearchParams({ project_id: projectId });
  for (const field of ["id", "name", "project_id", "tenant_id", scopeField]) query.append("fields", field);
  const rows = await readNetworkScopeRows(regionId, query);
  const networks = new Map<string, AddressScopeNetwork>();
  let incomplete = false;
  for (const row of rows) {
    if (!neutronResourceOwnedByProject(row, projectId)) {
      if (row.project_id == null && row.tenant_id == null) incomplete = true;
      continue;
    }
    if (row[scopeField] === undefined) incomplete = true;
    else if (row[scopeField] === resource.id) networks.set(row.id, { id: row.id, name: row.name ?? null });
  }
  return { networks: [...networks.values()], incomplete };
}

async function guardWrite(expected: NetworkSharingScope, actionLabel: string) {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded;
  const { projectId, regionId } = guarded.context.scope;
  const fail = (status: 403 | 404) => ({ ok: false as const, result: mutationFailure(mutationErrorForStatus(status, actionLabel), guarded.context.scope) });
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) return fail(404);
  const scope = { projectId, regionId };
  const { keystoneProjectRoles } = await getSession();
  if (!hasNeutronNetworkSharingRole(keystoneProjectRoles)) return fail(403);
  const support = extensionSupport(await discoverNetworkCapabilities(regionId), NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes");
  if (support.status !== "supported") return { ok: false as const, result: mutationFailure({
    code: "service-unavailable", message: support.message, retryable: support.status === "unknown",
  }, scope) };
  return { ok: true as const, scope };
}

function validationFailure(scope: NetworkSharingScope, message: string) {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

async function ownedAddressScope(scope: NetworkSharingScope, id: string) {
  const { address_scope: resource } = response.parse(await openstackRequest({
    ...service, regionId: scope.regionId, path: `${endpoint}/${id}`, errorMode: "throw",
  }));
  if (resource.id !== id) throw new OpenStackPayloadError("Unexpected address scope ID");
  if (!neutronResourceOwnedByProject(resource, scope.projectId)) throw new OpenStackRequestError(403, "Address scope belongs to another project");
  return resource;
}

function readFailure(error: unknown, scope: NetworkSharingScope, actionLabel: string) {
  unstable_rethrow(error);
  if (error instanceof OpenStackRequestError) return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
  return mutationFailure({ code: "service-error", message: "Could not verify the address scope. Refresh before retrying.", retryable: true }, scope);
}

export async function createAddressScope(expected: NetworkSharingScope, input: CreateAddressScopeInput): Promise<MutationResult<AddressScopeChoice>> {
  const actionLabel = "create an address scope";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const parsed = addressScopeCreateSchema.safeParse(input);
  if (!parsed.success) return validationFailure(scope, parsed.error.issues[0]?.message ?? "Enter valid address scope settings.");
  const { name, ipVersion } = parsed.data;
  return executeOpenStackMutation({
    ...service, scope, actionLabel, method: "POST", path: endpoint,
    body: { address_scope: { name, ip_version: ipVersion } },
    invalidates: [catalog, "/networking/subnet-pools", "/networking/rbac-policies"],
    successMessage: "Address scope created.",
    transform: (payload) => {
      const { address_scope: resource } = response.parse(payload);
      if (!neutronResourceOwnedByProject(resource, scope.projectId) || resource.ip_version !== ipVersion || resource.shared)
        throw new OpenStackPayloadError("Unexpected address scope ownership, IP version, or access");
      return resource;
    },
  });
}

export async function renameAddressScope(expected: NetworkSharingScope, rawId: string, input: { name: string }): Promise<MutationResult<AddressScopeChoice>> {
  const actionLabel = "rename this address scope";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const id = addressScopeIdSchema.safeParse(rawId);
  const parsed = addressScopeRenameSchema.safeParse(input);
  if (!id.success || !parsed.success) return validationFailure(scope, "Enter a valid address scope name.");
  try {
    const resource = await ownedAddressScope(scope, id.data);
    return await executeOpenStackMutation({
      ...service, scope, actionLabel, method: "PUT", path: `${endpoint}/${resource.id}`,
      body: { address_scope: { name: parsed.data.name } },
      invalidates: [catalog, `${catalog}/${resource.id}`, "/networking/rbac-policies", "/networking/subnet-pools"],
      successMessage: "Address scope renamed.",
      transform: (payload) => {
        const { address_scope: updated } = response.parse(payload);
        if (updated.id !== resource.id || !neutronResourceOwnedByProject(updated, scope.projectId) || updated.ip_version !== resource.ip_version)
          throw new OpenStackPayloadError("Unexpected address scope ID, ownership, or IP version");
        return updated;
      },
    });
  } catch (error) {
    return readFailure(error, scope, actionLabel);
  }
}

export async function deleteAddressScope(expected: NetworkSharingScope, rawId: string, confirmation: string): Promise<MutationResult<null>> {
  const actionLabel = "delete this address scope";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const id = addressScopeIdSchema.safeParse(rawId);
  if (!id.success) return validationFailure(scope, "Select a valid address scope.");
  try {
    const resource = await ownedAddressScope(scope, id.data);
    if (confirmation !== (resource.name || resource.id)) return validationFailure(scope, "Enter the current address scope name or, if unnamed, its ID to confirm deletion.");
    const result = await executeOpenStackMutation({
      ...service, scope, actionLabel, method: "DELETE", path: `${endpoint}/${resource.id}`,
      invalidates: [catalog, `${catalog}/${resource.id}`, "/networking/subnet-pools", "/networking/rbac-policies"],
      successMessage: "Address scope deleted.",
    });
    if (!result.ok && result.error.status === 409) return mutationFailure({
      ...result.error,
      message: "Neutron cannot delete this address scope while a subnet pool is associated with it. Check the linked pools and projects this scope is shared with.",
    }, scope);
    return result;
  } catch (error) {
    return readFailure(error, scope, actionLabel);
  }
}
