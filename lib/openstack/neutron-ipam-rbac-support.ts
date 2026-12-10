import "server-only";

import { extensionSupport, type OpenStackServiceCapabilities } from "./capabilities";
import {
  NEUTRON_ADDRESS_SCOPE_EXTENSION,
  NEUTRON_RBAC_ADDRESS_SCOPE_EXTENSION,
  NEUTRON_RBAC_POLICIES_EXTENSION,
  NEUTRON_RBAC_SUBNET_POOL_EXTENSION,
  NEUTRON_SUBNET_ALLOCATION_EXTENSION,
} from "./capabilities-server";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { probeNeutronRbacType } from "./neutron-rbac-capability-probe";

export function neutronAddressScopeRbacSupported(capabilities: OpenStackServiceCapabilities) {
  return [NEUTRON_ADDRESS_SCOPE_EXTENSION, NEUTRON_RBAC_ADDRESS_SCOPE_EXTENSION, NEUTRON_RBAC_POLICIES_EXTENSION]
    .every((alias) => extensionSupport(capabilities, alias, "Address scope sharing").status === "supported");
}

export async function neutronSubnetPoolRbacSupported(
  scope: NetworkSharingScope,
  capabilities: OpenStackServiceCapabilities,
) {
  const supports = (alias: string) => extensionSupport(capabilities, alias, "Subnet pool sharing").status === "supported";
  return supports(NEUTRON_SUBNET_ALLOCATION_EXTENSION) && supports(NEUTRON_RBAC_POLICIES_EXTENSION) &&
    (supports(NEUTRON_RBAC_SUBNET_POOL_EXTENSION) || probeNeutronRbacType(scope, "subnetpool"));
}
