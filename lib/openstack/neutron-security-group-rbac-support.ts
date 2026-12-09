import "server-only";

import { extensionSupport, type OpenStackServiceCapabilities } from "./capabilities";
import {
  NEUTRON_RBAC_POLICIES_EXTENSION,
  NEUTRON_RBAC_SECURITY_GROUPS_EXTENSION,
  NEUTRON_SECURITY_GROUP_EXTENSION,
} from "./capabilities-server";

export function neutronSecurityGroupRbacSupported(capabilities: OpenStackServiceCapabilities) {
  return [
    NEUTRON_SECURITY_GROUP_EXTENSION,
    NEUTRON_RBAC_POLICIES_EXTENSION,
    NEUTRON_RBAC_SECURITY_GROUPS_EXTENSION,
  ].every((alias) =>
    extensionSupport(capabilities, alias, "Security group sharing").status === "supported",
  );
}
