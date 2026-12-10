import "server-only";

import { createLogger } from "@/lib/logging";
import { getApiMicroversionPolicy } from "@/lib/deployment-config";
import {
  compareMicroversions,
  microversionSupport,
  parseAdditiveVersionDiscovery,
  parseExtensionAliases,
  parseMicroversionDiscovery,
  preferredMicroversionSupport,
  type OpenStackServiceCapabilities,
} from "@/lib/openstack/capabilities";
import { openstackRequest } from "@/lib/openstack/request-server";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import { getSession } from "@/lib/session";
import { configuredApiMicroversion } from "@/lib/openstack/microversion-policy";
import {
  MANILA_BASELINE_MICROVERSION,
  MANILA_DETAIL_MICROVERSION,
  MANILA_RECYCLE_BIN_MICROVERSION,
  MANILA_RESOURCE_LOCKS_MICROVERSION,
} from "@/lib/openstack/manila-microversions";
import {
  MAGNUM_BASELINE_MICROVERSION,
  MAGNUM_DETAIL_MICROVERSION,
  magnumApiVersion,
} from "@/lib/openstack/magnum-microversions";

const logger = createLogger("openstack.capabilities");

export const NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION = "2.85";
export const NEUTRON_ALLOWED_ADDRESS_PAIRS_REJECT_MULTICAST_EXTENSION =
  "aap-reject-multicast";
export const NEUTRON_ALLOWED_ADDRESS_PAIRS_EXTENSION = "allowed-address-pairs";
export const NEUTRON_ADDRESS_GROUP_EXTENSION = "address-group";
export const NEUTRON_RBAC_ADDRESS_GROUP_EXTENSION = "rbac-address-group";
export const NEUTRON_ADDRESS_SCOPE_EXTENSION = "address-scope";
export const NEUTRON_RBAC_ADDRESS_SCOPE_EXTENSION = "rbac-address-scope";
export const NEUTRON_SUBNET_ALLOCATION_EXTENSION = "subnet_allocation";
export const NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION = "default-subnetpools";
export const NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION = "subnetpool-prefix-ops";
export const NEUTRON_RBAC_SUBNET_POOL_EXTENSION = "rbac-subnetpool";
export const NEUTRON_RBAC_SECURITY_GROUPS_EXTENSION = "rbac-security-groups";
export const NEUTRON_RBAC_POLICIES_EXTENSION = "rbac-policies";
export const NEUTRON_ATOMIC_EXTRA_ROUTE_EXTENSION = "extraroute-atomic";
export const NEUTRON_L3_CONNTRACK_HELPER_EXTENSION = "l3-conntrack-helper";
export const NEUTRON_PORT_BINDING_EXTENSION = "binding";
export const NEUTRON_PORT_HARDWARE_OFFLOAD_TYPE_EXTENSION =
  "port-hardware-offload-type";
export const NEUTRON_PORT_IP_ALLOCATION_EXTENSION = "ip_allocation";
export const NEUTRON_PORT_MAC_ADDRESS_REGENERATE_EXTENSION =
  "port-mac-address-regenerate";
export const NEUTRON_PORT_NUMA_AFFINITY_POLICY_EXTENSION =
  "port-numa-affinity-policy";
export const NEUTRON_PORT_NUMA_AFFINITY_POLICY_SOCKET_EXTENSION =
  "port-numa-affinity-policy-socket";
export const NEUTRON_PORT_RESOURCE_REQUEST_EXTENSION = "port-resource-request";
export const NEUTRON_PORT_RESOURCE_REQUEST_GROUPS_EXTENSION =
  "port-resource-request-groups";
export const NEUTRON_PORT_TRUSTED_VIF_EXTENSION = "port-trusted-vif";
export const NEUTRON_DNS_DOMAIN_PORTS_EXTENSION = "dns-domain-ports";
export const NEUTRON_DNS_INTEGRATION_EXTENSION = "dns-integration";
export const NEUTRON_EXTERNAL_NETWORK_EXTENSION = "external-net";
export const NEUTRON_EXTERNAL_GATEWAY_MULTIHOMING_EXTENSION =
  "external-gateway-multihoming";
export const NEUTRON_ENABLE_DEFAULT_ROUTE_BFD_EXTENSION =
  "enable-default-route-bfd";
export const NEUTRON_ENABLE_DEFAULT_ROUTE_ECMP_EXTENSION =
  "enable-default-route-ecmp";
export const NEUTRON_EXTRA_DHCP_OPTIONS_EXTENSION = "extra_dhcp_opt";
export const NEUTRON_NETWORK_AVAILABILITY_ZONE_EXTENSION =
  "network_availability_zone";
export const NEUTRON_NETWORK_IP_AVAILABILITY_EXTENSION =
  "network-ip-availability";
export const NEUTRON_NETWORK_IP_AVAILABILITY_DETAILS_EXTENSION =
  "network-ip-availability-details";
export const NEUTRON_NETWORK_MTU_WRITABLE_EXTENSION = "net-mtu-writable";
export const NEUTRON_PORT_SECURITY_EXTENSION = "port-security";
export const NEUTRON_QOS_EXTENSION = "qos";
export const NEUTRON_QOS_BANDWIDTH_DIRECTION_EXTENSION = "qos-bw-limit-direction";
export const NEUTRON_QOS_MINIMUM_BANDWIDTH_INGRESS_EXTENSION = "qos-bw-minimum-ingress";
export const NEUTRON_QOS_RULE_TYPE_DETAILS_EXTENSION = "qos-rule-type-details";
export const NEUTRON_QOS_FLOATING_IP_EXTENSION = "qos-fip";
export const NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION =
  "qos-fip-network-policy";
export const NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION =
  "floating-ip-port-forwarding";
export const NEUTRON_FLOATING_IP_PORT_FORWARDING_DESCRIPTION_EXTENSION =
  "floating-ip-port-forwarding-description";
export const NEUTRON_FLOATING_IP_PORT_FORWARDING_PORT_RANGES_EXTENSION =
  "floating-ip-port-forwarding-port-ranges";
export const NEUTRON_QOS_GATEWAY_IP_EXTENSION = "qos-gateway-ip";
export const NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION =
  "qos-port-network-policy";
export const NEUTRON_ROUTER_AVAILABILITY_ZONE_EXTENSION =
  "router_availability_zone";
export const NEUTRON_SECURITY_GROUP_EXTENSION = "security-group";
export const NEUTRON_SECURITY_GROUP_REMOTE_ADDRESS_GROUP_EXTENSION =
  "security-groups-remote-address-group";
export const NEUTRON_STATEFUL_SECURITY_GROUP_EXTENSION =
  "stateful-security-group";
export const NEUTRON_REVISION_IF_MATCH_EXTENSION = "revision-if-match";
export const NEUTRON_STANDARD_ATTRIBUTE_REVISION_EXTENSION =
  "standard-attr-revisions";
export const NEUTRON_STANDARD_ATTRIBUTE_TAG_EXTENSION = "standard-attr-tag";
export const NEUTRON_SUBNET_DNS_PUBLISH_FIXED_IP_EXTENSION =
  "subnet-dns-publish-fixed-ip";
export const NEUTRON_UPLINK_STATUS_PROPAGATION_EXTENSION =
  "uplink-status-propagation";
export const NEUTRON_UPLINK_STATUS_PROPAGATION_UPDATABLE_EXTENSION =
  "uplink-status-propagation-updatable";
export const NEUTRON_VLAN_TRANSPARENCY_EXTENSION = "vlan-transparent";
export const CINDER_BASELINE_MICROVERSION = "3.0";
export const CINDER_DETAIL_MICROVERSION = "3.65";
export const CINDER_IN_USE_SNAPSHOT_MICROVERSION = "3.66";
export const OCTAVIA_BASELINE_MICROVERSION = "2.0";
export const OCTAVIA_TAGS_MICROVERSION = "2.5";
export const OCTAVIA_FLAVORS_MICROVERSION = "2.6";
export const OCTAVIA_AVAILABILITY_ZONE_MICROVERSION = "2.14";

function unavailable(
  serviceType: string,
  message: string,
): OpenStackServiceCapabilities {
  return {
    discoveryStatus: "unavailable",
    message,
    serviceType,
  };
}

function versionRoot(endpoint: string, majorVersion: RegExp): string {
  const url = new URL(endpoint);
  const segments = url.pathname.split("/").filter(Boolean);
  const versionIndex = segments.findIndex((segment) =>
    majorVersion.test(segment),
  );
  if (versionIndex >= 0) {
    url.pathname = `/${segments.slice(0, versionIndex + 1).join("/")}`;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

function unversionedRoot(endpoint: string, majorVersion: RegExp): string {
  const url = new URL(endpoint);
  const segments = url.pathname.split("/").filter(Boolean);
  const versionIndex = segments.findIndex((segment) =>
    majorVersion.test(segment),
  );
  if (versionIndex >= 0) {
    url.pathname = `/${segments.slice(0, versionIndex).join("/")}`;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

export async function hasDesignateServiceBindingRevision(
  regionId: string,
  endpoint: string,
) {
  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: unversionedRoot(endpoint, /^v2(?:\.\d+)?$/i),
    regionId,
    serviceName: "designate",
    serviceType: "dns",
    path: "/",
  });
  const revision = parseAdditiveVersionDiscovery(payload, 2)?.microversions
    ?.maximum;
  // This is a release hint. Only Designate knows the effective supported_record_type list.
  return revision != null && compareMicroversions(revision, "2.2") >= 0;
}

export async function discoverComputeCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const configuredMicroversionMaximum = configuredApiMicroversion(
    getApiMicroversionPolicy(),
    "compute",
    regionId,
  );
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "compute", "nova", token)
    : null;
  if (!endpoint) {
    const capabilities = unavailable(
      "compute",
      "Compute API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: versionRoot(endpoint, /^v2(?:\.1)?$/i),
    regionId,
    serviceType: "compute",
    serviceName: "nova",
    path: "/",
  });
  const discovery = parseMicroversionDiscovery(payload);

  if (!discovery) {
    logger.warn("compute-microversions-unavailable", { regionId });
    const capabilities = unavailable(
      "compute",
      "Compute API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const { microversions } = discovery;

  return {
    ...(configuredMicroversionMaximum ? { configuredMicroversionMaximum } : {}),
    discoveryStatus: "available",
    message: microversions
      ? `Compute API microversions ${microversions.minimum} through ${microversions.maximum} are available.${configuredMicroversionMaximum ? ` Sunrise will not request newer than ${configuredMicroversionMaximum}.` : ""}`
      : "The Compute API does not advertise microversion support.",
    microversions,
    serviceType: "compute",
  };
}

export async function discoverNetworkCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "network", "neutron", token)
    : null;
  if (!endpoint) {
    return unavailable(
      "network",
      "Networking API extension discovery was unavailable.",
    );
  }
  const payload = await openstackRequest<unknown>({
    endpointOverride: endpoint,
    regionId,
    serviceType: "network",
    serviceName: "neutron",
    path: "/v2.0/extensions",
  });
  const extensions = parseExtensionAliases(payload);

  if (!extensions) {
    logger.warn("network-extensions-unavailable", { regionId });
    return unavailable(
      "network",
      "Networking API extension discovery was unavailable.",
    );
  }

  return {
    discoveryStatus: "available",
    extensions,
    message: `${extensions.length} Networking API extensions are available.`,
    serviceType: "network",
  };
}

export async function discoverContainerInfrastructureCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const configuredMicroversionMaximum = configuredApiMicroversion(
    getApiMicroversionPolicy(),
    "container-infra",
    regionId,
  );
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "container-infra", "magnum", token)
    : null;
  if (!endpoint) {
    const capabilities = unavailable(
      "container-infra",
      "Container Infrastructure API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }

  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: unversionedRoot(endpoint, /^v1$/i),
    regionId,
    serviceType: "container-infra",
    serviceName: "magnum",
    path: "/",
  });
  const discovery = parseMicroversionDiscovery(payload);

  if (!discovery) {
    logger.warn("container-infrastructure-microversions-unavailable", {
      regionId,
    });
    const capabilities = unavailable(
      "container-infra",
      "Container Infrastructure API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const { microversions } = discovery;

  return {
    ...(configuredMicroversionMaximum ? { configuredMicroversionMaximum } : {}),
    discoveryStatus: "available",
    message: microversions
      ? `Container Infrastructure API microversions ${microversions.minimum} through ${microversions.maximum} are available.${configuredMicroversionMaximum ? ` Sunrise will not request newer than ${configuredMicroversionMaximum}.` : ""}`
      : "The Container Infrastructure API does not advertise microversion support.",
    microversions,
    serviceType: "container-infra",
  };
}

export async function discoverLoadBalancerCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const configuredMicroversionMaximum = configuredApiMicroversion(
    getApiMicroversionPolicy(),
    "load-balancer",
    regionId,
  );
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "load-balancer", "octavia", token)
    : null;
  if (!endpoint) {
    const capabilities = unavailable(
      "load-balancer",
      "Load Balancing API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }

  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: unversionedRoot(endpoint, /^v2(?:\.0)?$/i),
    regionId,
    serviceType: "load-balancer",
    serviceName: "octavia",
    path: "/",
  });
  const discovery = parseAdditiveVersionDiscovery(payload, 2);

  if (!discovery?.microversions) {
    logger.warn("load-balancer-microversions-unavailable", { regionId });
    const capabilities = unavailable(
      "load-balancer",
      "Load Balancing API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const { microversions } = discovery;

  return {
    ...(configuredMicroversionMaximum ? { configuredMicroversionMaximum } : {}),
    discoveryStatus: "available",
    message: `Load Balancing API microversions ${microversions.minimum} through ${microversions.maximum} are available.${configuredMicroversionMaximum ? ` Sunrise will not request newer than ${configuredMicroversionMaximum}.` : ""}`,
    microversions,
    serviceType: "load-balancer",
  };
}

export async function discoverSharedFileSystemCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const configuredMicroversionMaximum = configuredApiMicroversion(
    getApiMicroversionPolicy(),
    "share",
    regionId,
  );
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "sharev2", "manila", token)
    : null;
  if (!endpoint) {
    const capabilities = unavailable(
      "share",
      "Shared File Systems API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }

  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: versionRoot(endpoint, /^v2$/i),
    regionId,
    serviceType: "sharev2",
    serviceName: "manila",
    path: "/",
  });
  const discovery = parseMicroversionDiscovery(payload);

  if (!discovery) {
    logger.warn("shared-file-system-microversions-unavailable", { regionId });
    const capabilities = unavailable(
      "share",
      "Shared File Systems API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const { microversions } = discovery;

  return {
    ...(configuredMicroversionMaximum ? { configuredMicroversionMaximum } : {}),
    discoveryStatus: "available",
    message: microversions
      ? `Shared File Systems API microversions ${microversions.minimum} through ${microversions.maximum} are available.${configuredMicroversionMaximum ? ` Sunrise will not request newer than ${configuredMicroversionMaximum}.` : ""}`
      : "The Shared File Systems API does not advertise microversion support.",
    microversions,
    serviceType: "share",
  };
}

export async function discoverBlockStorageCapabilities(
  regionId: string,
): Promise<OpenStackServiceCapabilities> {
  const configuredMicroversionMaximum = configuredApiMicroversion(
    getApiMicroversionPolicy(),
    "volume",
    regionId,
  );
  const session = await getSession();
  const token = session.keystoneProjectToken;
  const endpoint = token
    ? await getServiceEndpoint(regionId, "volumev3", "cinder", token)
    : null;
  if (!endpoint) {
    const capabilities = unavailable(
      "volume",
      "Block Storage API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }

  const payload = await openstackRequest<unknown>({
    acceptedStatuses: [300],
    endpointOverride: versionRoot(endpoint, /^v3$/i),
    regionId,
    serviceType: "volumev3",
    serviceName: "cinder",
    path: "/",
  });
  const discovery = parseMicroversionDiscovery(payload);

  if (!discovery) {
    logger.warn("block-storage-microversions-unavailable", { regionId });
    const capabilities = unavailable(
      "volume",
      "Block Storage API microversion discovery was unavailable.",
    );
    return configuredMicroversionMaximum
      ? { ...capabilities, configuredMicroversionMaximum }
      : capabilities;
  }
  const { microversions } = discovery;

  return {
    ...(configuredMicroversionMaximum ? { configuredMicroversionMaximum } : {}),
    discoveryStatus: "available",
    message: microversions
      ? `Block Storage API microversions ${microversions.minimum} through ${microversions.maximum} are available.${configuredMicroversionMaximum ? ` Sunrise will not request newer than ${configuredMicroversionMaximum}.` : ""}`
      : "The Block Storage API does not advertise microversion support.",
    microversions,
    serviceType: "volume",
  };
}

export async function cinderDetailApiVersion(regionId?: string) {
  if (!regionId) return `volume ${CINDER_BASELINE_MICROVERSION}`;

  const capabilities = await discoverBlockStorageCapabilities(regionId);
  const support = preferredMicroversionSupport(
    capabilities,
    CINDER_BASELINE_MICROVERSION,
    CINDER_DETAIL_MICROVERSION,
    "Extended Block Storage details",
  );
  if (support.status === "unsupported") {
    throw new Error(support.message);
  }

  return `volume ${support.requestedMicroversion ?? CINDER_BASELINE_MICROVERSION}`;
}

export async function magnumDetailApiVersion(regionId?: string) {
  if (!regionId) return magnumApiVersion(MAGNUM_BASELINE_MICROVERSION);

  const capabilities =
    await discoverContainerInfrastructureCapabilities(regionId);
  const support = preferredMicroversionSupport(
    capabilities,
    MAGNUM_BASELINE_MICROVERSION,
    MAGNUM_DETAIL_MICROVERSION,
    "Extended Container Infrastructure details",
  );
  if (support.status === "unsupported") {
    throw new Error(support.message);
  }

  return magnumApiVersion(
    support.requestedMicroversion ?? MAGNUM_BASELINE_MICROVERSION,
  );
}

export async function manilaDetailApiVersion(regionId?: string) {
  if (!regionId) return MANILA_BASELINE_MICROVERSION;

  const capabilities = await discoverSharedFileSystemCapabilities(regionId);
  const support = preferredMicroversionSupport(
    capabilities,
    MANILA_BASELINE_MICROVERSION,
    MANILA_DETAIL_MICROVERSION,
    "Extended Shared File Systems details",
  );
  if (support.status === "unsupported") {
    throw new Error(support.message);
  }

  return support.requestedMicroversion ?? MANILA_BASELINE_MICROVERSION;
}

export async function manilaRecycleBinSupport(regionId: string) {
  return microversionSupport(
    await discoverSharedFileSystemCapabilities(regionId),
    MANILA_RECYCLE_BIN_MICROVERSION,
    "The share recycle bin",
  );
}

export async function manilaShareLocksSupport(regionId: string) {
  return microversionSupport(
    await discoverSharedFileSystemCapabilities(regionId),
    MANILA_RESOURCE_LOCKS_MICROVERSION,
    "Share deletion locks",
  );
}

export async function discoverDeploymentCapabilities(regionId: string) {
  const [compute, containerInfra, loadBalancer, network, share, volume] =
    await Promise.all([
      discoverComputeCapabilities(regionId),
      discoverContainerInfrastructureCapabilities(regionId),
      discoverLoadBalancerCapabilities(regionId),
      discoverNetworkCapabilities(regionId),
      discoverSharedFileSystemCapabilities(regionId),
      discoverBlockStorageCapabilities(regionId),
    ]);
  return { compute, containerInfra, loadBalancer, network, share, volume };
}
