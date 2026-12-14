/**
 * Type definitions for Neutron (Network) API
 */

export interface SecurityGroupRule {
  id: string;
  description: string;
  security_group_id: string;
  direction: "egress" | "ingress";
  ethertype: "IPv4" | "IPv6";
  port_range_max: number | null;
  port_range_min: number | null;
  protocol: string | null;
  remote_group_id: string | null;
  remote_address_group_id?: string | null;
  remote_group_name: string | null;
  remote_ip_prefix: string | null;
  tenant_id: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  revision_number: number;
  tags: string[];
}

export interface AddressGroup {
  id: string;
  name: string;
  description: string;
  tenant_id?: string;
  project_id?: string;
  addresses: string[];
  tags?: string[];
  created_at?: string;
  updated_at?: string;
  revision_number?: number;
}

export interface SecurityGroup {
  id: string;
  name: string;
  description: string;
  tenant_id: string;
  project_id: string;
  created_at: string;
  updated_at: string;
  revision_number: number;
  stateful?: boolean;
  security_group_rules: SecurityGroupRule[];
  tags: string[];
}

export interface AllocationPool {
  start: string;
  end: string;
}

export interface HostRoute {
  destination: string;
  nexthop: string;
}

export type IPv6AddressMode = "slaac" | "dhcpv6-stateful" | "dhcpv6-stateless";

export type IPv6ConfigurationMode =
  | "none"
  | "slaac-openstack"
  | "slaac-external"
  | "dhcpv6-stateful"
  | "dhcpv6-stateless";

export interface Subnet {
  id: string;
  name: string;
  description: string;
  network_id: string;
  tenant_id: string;
  project_id: string;
  ip_version: 4 | 6;
  cidr: string;
  gateway_ip: string | null;
  allocation_pools: AllocationPool[];
  dns_nameservers: string[];
  host_routes: HostRoute[];
  enable_dhcp: boolean;
  ipv6_address_mode: IPv6AddressMode | null;
  ipv6_ra_mode: IPv6AddressMode | null;
  subnetpool_id: string | null;
  dns_publish_fixed_ip?: boolean;
  segment_id?: string | null;
  service_types?: string[];
  tags: string[];
  created_at: string;
  updated_at: string;
  revision_number: number;
}

export interface RouterExternalFixedIp {
  subnet_id: string;
  ip_address: string;
  port_id?: string;
}

export interface RouterExternalGatewayInfo {
  network_id: string;
  enable_snat: boolean;
  qos_policy_id?: string | null;
  external_fixed_ips: RouterExternalFixedIp[];
}

export interface NeutronAvailabilityZone {
  name: string;
  resource: string;
  state: string;
}

export interface Router {
  id: string;
  name: string;
  description: string;
  status: string;
  admin_state_up: boolean;
  tenant_id: string;
  project_id: string;
  external_gateway_info: RouterExternalGatewayInfo | null;
  external_gateways?: RouterExternalGatewayInfo[];
  qos_policy_id?: string | null;
  qos_network_policy_id?: string | null;
  enable_default_route_bfd?: boolean;
  enable_default_route_ecmp?: boolean;
  routes: HostRoute[];
  distributed: boolean;
  ha: boolean;
  availability_zone_hints: string[];
  availability_zones: string[];
  flavor_id?: string | null;
  tags?: string[];
  created_at: string;
  updated_at: string;
  revision_number?: number;
}

export interface RouterConntrackHelper {
  id: string;
  helper: string;
  port: number;
  protocol: "dccp" | "icmp" | "ipv6-icmp" | "sctp" | "tcp" | "udp";
}

export interface FloatingIpPortDetails {
  name: string;
  network_id: string;
  mac_address: string;
  admin_state_up: boolean;
  status: string;
  device_id: string;
  device_owner: string;
}

export interface FloatingIp {
  id: string;
  description: string;
  floating_network_id: string;
  floating_ip_address: string;
  router_id: string | null;
  port_id: string | null;
  fixed_ip_address: string | null;
  tenant_id: string;
  project_id: string;
  status: string;
  qos_policy_id?: string | null;
  qos_network_policy_id?: string | null;
  dns_domain?: string;
  dns_name?: string;
  port_details?: FloatingIpPortDetails | null;
  tags?: string[];
  created_at: string;
  updated_at: string;
  revision_number?: number;
}

export interface FloatingIpPortForwarding {
  id: string;
  internal_port_id: string;
  internal_ip_address: string;
  internal_port?: number | null;
  external_port?: number | null;
  internal_port_range?: string | null;
  external_port_range?: string | null;
  protocol: string;
  description?: string;
}

export interface QosPolicyRule {
  id: string;
  type?: string;
  [key: string]: unknown;
}

export interface QosPolicy {
  id: string;
  name: string;
  description?: string;
  shared: boolean;
  is_default?: boolean;
  tenant_id?: string;
  project_id?: string;
  rules: QosPolicyRule[];
  tags?: string[];
  created_at?: string;
  updated_at?: string;
  revision_number?: number;
}

export interface Port {
  id: string;
  name: string;
  network_id: string;
  network_name: string;
  tenant_id: string;
  mac_address: string;
  admin_state_up: boolean;
  status: string;
  device_id: string;
  device_owner: string;
  fixed_ips: {
    subnet_id: string;
    ip_address: string;
  }[];
  allowed_address_pairs: Array<{
    ip_address: string;
    mac_address: string;
  }>;
  extra_dhcp_opts: Array<{
    ip_version?: 4 | 6;
    opt_name: string;
    opt_value: string | null;
  }>;
  security_groups: string[];
  description: string;
  "binding:vnic_type"?: string;
  "binding:host_id"?: string;
  "binding:profile"?: Record<string, unknown>;
  hardware_offload_type?: string | null;
  numa_affinity_policy?: string | null;
  trusted?: boolean | null;
  dns_name: string;
  dns_assignment: {
    ip_address: string;
    hostname: string;
    fqdn: string;
  }[];
  dns_domain: string;
  port_security_enabled: boolean;
  qos_policy_id: string | null;
  qos_network_policy_id: string | null;
  propagate_uplink_status?: boolean;
  ip_allocation?: string;
  resource_request?: unknown;
  tags: string[];
  created_at: string;
  updated_at: string;
  revision_number: number;
  project_id: string;
}
export interface Network {
  id: string;
  name: string;
  tenant_id: string;
  admin_state_up: boolean;
  mtu: number;
  vlan_transparent?: boolean | null;
  status: string;
  subnets: string[];
  shared: boolean;
  availability_zone_hints: string[];
  availability_zones: string[];
  ipv4_address_scope?: null | string;
  ipv6_address_scope?: null | string;
  "router:external": boolean;
  description: string;
  dns_domain: string;
  port_security_enabled: boolean;
  qos_policy_id: string | null;
  l2_adjacency: boolean;
  tags?: string[];
  created_at: string;
  updated_at: string;
  revision_number?: number;
  project_id: string;
}

// Keep counters as decimal strings across the server/client boundary.
export interface NetworkIpAvailabilityDetails {
  total_ips_in_subnet: string;
  total_ips_in_allocation_pool: string;
  used_ips_in_subnet: string;
  used_ips_in_allocation_pool: string;
}

export interface SubnetIpAvailability {
  subnet_id: string;
  subnet_name: string;
  ip_version: 4 | 6;
  cidr: string;
  total_ips: string;
  used_ips: string;
  ip_availability_details?: NetworkIpAvailabilityDetails;
}

export interface NetworkIpAvailability {
  network_id: string;
  network_name: string;
  tenant_id?: string;
  project_id?: string;
  total_ips: string;
  used_ips: string;
  subnet_ip_availability: SubnetIpAvailability[];
  ip_availability_details?: NetworkIpAvailabilityDetails;
}
