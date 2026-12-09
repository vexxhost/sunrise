import "server-only";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  extensionSupport,
  type OpenStackServiceCapabilities,
} from "./capabilities";
import {
  NEUTRON_ADDRESS_GROUP_EXTENSION,
  NEUTRON_RBAC_ADDRESS_GROUP_EXTENSION,
  NEUTRON_RBAC_POLICIES_EXTENSION,
} from "./capabilities-server";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { openstackRequest } from "./request-server";

const typedPolicies = z.object({
  rbac_policies: z.array(z.object({ object_type: z.literal("address_group") })),
});

export async function neutronAddressGroupRbacSupported(
  { regionId, projectId }: NetworkSharingScope,
  capabilities: OpenStackServiceCapabilities,
) {
  const supports = (alias: string) =>
    extensionSupport(capabilities, alias, "Address group sharing").status ===
    "supported";
  if (
    !supports(NEUTRON_ADDRESS_GROUP_EXTENSION) ||
    !supports(NEUTRON_RBAC_POLICIES_EXTENSION)
  )
    return false;
  if (supports(NEUTRON_RBAC_ADDRESS_GROUP_EXTENSION)) return true;

  // Older ML2/OVN releases omit the alias. Neutron validates object_type on
  // the existing RBAC collection, so probe the scoped, read-only API instead.
  try {
    const query = new URLSearchParams({
      project_id: projectId,
      object_type: "address_group",
      fields: "object_type",
    });
    const payload = await openstackRequest({
      regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: `/v2.0/rbac-policies?${query}`,
      errorMode: "throw",
    });
    return typedPolicies.safeParse(payload).success;
  } catch (error) {
    unstable_rethrow(error);
    return false;
  }
}
