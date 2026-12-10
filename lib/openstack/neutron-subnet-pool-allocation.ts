import type { IPv6ConfigurationMode, Network, Subnet } from "@/types/openstack";
import { usesIpv6AutoAddressing } from "./neutron-ipv6";
import type { SubnetPoolChoice } from "./neutron-policy-resource-choices";

export function regionalDefaultSubnetPool(
  pools: readonly SubnetPoolChoice[],
  ipVersion: 4 | 6,
) {
  const defaults = pools.filter((pool) => pool.ip_version === ipVersion && pool.is_default === true);
  return defaults.length === 1 ? defaults[0] : undefined;
}

export function subnetPoolPrefixLengthError(
  pool: SubnetPoolChoice,
  prefixLength: number,
  ipv6Mode: IPv6ConfigurationMode,
) {
  if (!Number.isInteger(prefixLength) || prefixLength < pool.min_prefixlen || prefixLength > pool.max_prefixlen)
    return `Enter a prefix length between /${pool.min_prefixlen} and /${pool.max_prefixlen}.`;
  if (pool.ip_version === 6 && usesIpv6AutoAddressing(ipv6Mode) && prefixLength !== 64)
    return "A /64 prefix is required for SLAAC and DHCPv6 stateless addressing.";
  return null;
}

export function subnetPoolMatchesNetwork(
  pool: SubnetPoolChoice,
  network: Pick<Network, "ipv4_address_scope" | "ipv6_address_scope">,
  subnets: ReadonlyArray<Pick<Subnet, "ip_version" | "subnetpool_id">>,
  ipVersion: 4 | 6,
) {
  if (pool.ip_version !== ipVersion) return false;
  const scope = ipVersion === 4 ? network.ipv4_address_scope : network.ipv6_address_scope;
  if (scope) return pool.address_scope_id === scope || pool.address_scope_id === undefined;
  const sameFamily = subnets.filter((subnet) => subnet.ip_version === ipVersion);
  return sameFamily.every((subnet) => subnet.subnetpool_id === undefined || subnet.subnetpool_id === pool.id ||
    (scope === undefined && Boolean(subnet.subnetpool_id)));
}

export function subnetPoolEmptyMessage(
  visiblePools: ReadonlyArray<Pick<SubnetPoolChoice, "ip_version">>,
  network: Pick<Network, "ipv4_address_scope" | "ipv6_address_scope">,
  subnets: ReadonlyArray<Pick<Subnet, "ip_version" | "subnetpool_id">>,
  ipVersion: 4 | 6,
) {
  const family = `IPv${ipVersion}`;
  const scope = ipVersion === 4 ? network.ipv4_address_scope : network.ipv6_address_scope;
  const sameFamily = subnets.filter((subnet) => subnet.ip_version === ipVersion);
  if (!scope && sameFamily.some((subnet) => subnet.subnetpool_id === null))
    return `This network already has manually addressed ${family} subnets. Use Manual CIDR here, or use a network without ${family} subnets to start allocating from a pool.`;
  if (!visiblePools.some((pool) => pool.ip_version === ipVersion))
    return `No ${family} subnet pools are available to this project.`;
  if (scope) return `None of this project's ${family} pools use this network's address scope.`;
  return `None of this project's ${family} pools match the pool already used on this network.`;
}
