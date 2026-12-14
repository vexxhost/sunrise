import { detectIpVersion } from "@/lib/network-address";
import type { Port } from "@/types/openstack";

export type RouterSubnetInterface = {
  id: string;
  portId: string;
  networkId: string;
  subnetId: string | null;
  addresses: string[];
  families: (4 | 6)[];
};

export function routerSubnetInterfaces(
  ports: readonly Pick<Port, "id" | "network_id" | "fixed_ips">[],
): RouterSubnetInterface[] {
  return ports.flatMap((port) => {
    // The detach operation targets a subnet, not an individual address.
    const addressesBySubnet = new Map<string | null, Set<string>>();
    for (const { subnet_id, ip_address } of port.fixed_ips) {
      const subnetId = subnet_id || null;
      let addresses = addressesBySubnet.get(subnetId);
      if (!addresses) {
        addresses = new Set();
        addressesBySubnet.set(subnetId, addresses);
      }
      if (ip_address) addresses.add(ip_address);
    }
    if (!addressesBySubnet.size) addressesBySubnet.set(null, new Set());

    return Array.from(addressesBySubnet, ([subnetId, addresses]) => ({
      id: `${port.id}:${subnetId ?? ""}`,
      portId: port.id,
      networkId: port.network_id,
      subnetId,
      addresses: [...addresses],
      families: [...new Set([...addresses].map(detectIpVersion))].filter(
        (version) => version !== 0,
      ),
    }));
  });
}
