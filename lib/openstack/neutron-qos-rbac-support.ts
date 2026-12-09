import "server-only";

import { extensionSupport, type OpenStackServiceCapabilities } from "./capabilities";
import {
  NEUTRON_QOS_EXTENSION,
  NEUTRON_RBAC_POLICIES_EXTENSION,
} from "./capabilities-server";

export function neutronQosRbacSupported(capabilities: OpenStackServiceCapabilities) {
  return [NEUTRON_QOS_EXTENSION, NEUTRON_RBAC_POLICIES_EXTENSION].every(
    (alias) => extensionSupport(capabilities, alias, "QoS policy sharing").status === "supported",
  );
}
