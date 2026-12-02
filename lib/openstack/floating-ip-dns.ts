import { resolveRecordsetName } from "@/lib/openstack/designate-recordset-input";

export type FloatingIpInstanceBinding = {
  serverId: string;
  portId: string;
  fixedIpAddress: string;
};

export function floatingIpAllocationRecordName({
  dns_name,
  dns_domain,
}: {
  dns_name?: string | null;
  dns_domain?: string | null;
}) {
  return dns_name && dns_domain
    ? resolveRecordsetName(dns_name, dns_domain, "A")?.toLowerCase()
    : undefined;
}
