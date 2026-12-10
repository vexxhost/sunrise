import "server-only";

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
import { probeNeutronRbacType } from "./neutron-rbac-capability-probe";

export async function neutronAddressGroupRbacSupported(
  scope: NetworkSharingScope,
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
  return supports(NEUTRON_RBAC_ADDRESS_GROUP_EXTENSION) || probeNeutronRbacType(scope, "address_group");
}
