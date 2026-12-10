import "server-only";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationErrorForStatus, mutationFailure } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { extensionSupport } from "./capabilities";
import { discoverNetworkCapabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION } from "./capabilities-server";
import { hasNeutronAdministratorRole, hasNeutronNetworkSharingRole } from "./neutron-access";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { subnetPoolSchema } from "./neutron-subnet-pool-model";
import { OpenStackPayloadError } from "./request";
import { openstackRequest } from "./request-server";

export const subnetPoolResponse = z.object({ subnetpool: subnetPoolSchema });
export const subnetPoolIdSchema = z.uuid().toLowerCase();
export const subnetPoolService = { serviceName: "neutron", serviceType: "network" } as const;

export async function guardSubnetPoolWrite(expected: NetworkSharingScope, actionLabel: string, requiredRole: "member" | "admin" = "member") {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded;
  const { projectId, regionId } = guarded.context.scope;
  const fail = (status: 403 | 404) => ({ ok: false as const, result: mutationFailure(mutationErrorForStatus(status, actionLabel), guarded.context.scope) });
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) return fail(404);
  const scope = { projectId, regionId };
  const { keystoneProjectRoles } = await getSession();
  const roleAllowed = requiredRole === "admin" ? hasNeutronAdministratorRole : hasNeutronNetworkSharingRole;
  if (!roleAllowed(keystoneProjectRoles)) return fail(403);
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  if (support.status !== "supported")
    return { ok: false as const, result: mutationFailure({ code: "service-unavailable", message: support.message, retryable: support.status === "unknown" }, scope) };
  return { ok: true as const, scope, capabilities };
}

export async function readSubnetPool(scope: NetworkSharingScope, id: string) {
  const { subnetpool } = subnetPoolResponse.parse(await openstackRequest({
    ...subnetPoolService, regionId: scope.regionId, path: `/v2.0/subnetpools/${id}`, errorMode: "throw",
  }));
  if (subnetpool.id !== id) throw new OpenStackPayloadError("Unexpected subnet pool ID");
  return subnetpool;
}
