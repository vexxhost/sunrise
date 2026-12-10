"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationErrorForStatus, mutationFailure, type MutationResult } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { extensionSupport } from "./capabilities";
import { discoverNetworkCapabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION } from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "./neutron-access";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listAddressScopeChoices } from "./neutron-policy-resource-choices";
import { subnetPoolCreateSchema, subnetPoolSchema, type CreateSubnetPoolInput, type SubnetPoolChoice } from "./neutron-subnet-pool-model";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";

const response = z.object({ subnetpool: subnetPoolSchema });

export async function createSubnetPool(expected: NetworkSharingScope, input: CreateSubnetPoolInput): Promise<MutationResult<SubnetPoolChoice>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const { projectId, regionId } = guarded.context.scope;
  const validation = (message: string) => mutationFailure({ code: "validation-failed", message, retryable: false }, guarded.context.scope);
  const parsed = subnetPoolCreateSchema.safeParse(input);
  if (!parsed.success) return validation(parsed.error.issues[0]?.message ?? "Enter valid subnet pool settings.");
  const actionLabel = "create a subnet pool";
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId))
    return mutationFailure(mutationErrorForStatus(404, actionLabel), guarded.context.scope);
  const scope = { projectId, regionId };
  const { keystoneProjectRoles } = await getSession();
  if (!hasNeutronNetworkSharingRole(keystoneProjectRoles)) return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
  const support = extensionSupport(await discoverNetworkCapabilities(regionId), NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  if (support.status !== "supported")
    return mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope);

  const { name, description, ipVersion, prefixes, minimum, defaultLength, maximum, addressScopeId } = parsed.data;
  if (addressScopeId) {
    try {
      const [addressScope] = await listAddressScopeChoices(scope, addressScopeId);
      if (addressScope?.id !== addressScopeId) return validation("This address scope is no longer available to the active project.");
      if (addressScope.ip_version !== ipVersion) return validation(`Choose an IPv${ipVersion} address scope.`);
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof OpenStackRequestError)
        return mutationFailure(mutationErrorForStatus(error.status, "use this address scope"), scope);
      return mutationFailure({ code: "service-error", message: "Could not verify access to this address scope. Refresh and try again.", retryable: true }, scope);
    }
  }

  return executeOpenStackMutation({
    serviceName: "neutron", serviceType: "network", scope, actionLabel,
    path: "/v2.0/subnetpools", method: "POST",
    // Neutron infers the IP family from the prefixes and defaults to private and non-default.
    body: { subnetpool: {
      name, description, prefixes,
      min_prefixlen: minimum, default_prefixlen: defaultLength, max_prefixlen: maximum,
      ...(addressScopeId ? { address_scope_id: addressScopeId } : {}),
    } },
    invalidates: ["/networking/subnet-pools", "/networking/rbac-policies"],
    successMessage: "Subnet pool created.",
    transform: (payload) => {
      const { subnetpool } = response.parse(payload);
      if (!neutronResourceOwnedByProject(subnetpool, projectId) || subnetpool.shared || subnetpool.is_default ||
        subnetpool.ip_version !== ipVersion || (subnetpool.address_scope_id ?? null) !== (addressScopeId ?? null))
        throw new OpenStackPayloadError("Unexpected subnet pool ownership, access, or address scope");
      return subnetpool;
    },
  });
}
