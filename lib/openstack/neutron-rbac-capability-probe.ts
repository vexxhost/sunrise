import "server-only";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { openstackRequest } from "./request-server";

// Older ML2/OVN releases support these types in the RBAC API but omit the aliases.
export async function probeNeutronRbacType(
  { regionId, projectId }: NetworkSharingScope,
  type: "address_group" | "subnetpool",
) {
  const typedPolicies = z.object({
    rbac_policies: z.array(z.object({ object_type: z.literal(type) })),
  });
  try {
    const query = new URLSearchParams({ project_id: projectId, object_type: type, fields: "object_type" });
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
