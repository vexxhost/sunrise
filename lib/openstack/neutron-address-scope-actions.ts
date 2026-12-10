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
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceName: "neutron", serviceType: "network" } as const;
const endpoint = "/v2.0/address-scopes";
const catalog = "/networking/address-scopes";
const response = z.object({ address_scope: addressScopeSchema });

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
