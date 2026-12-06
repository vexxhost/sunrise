import { normalizeMutationProjectId } from "@/lib/mutations";
import type { Port } from "@/types/openstack";
import {
  designateAddressMatchSchema,
  type DesignateAddressMatch,
} from "./designate-address-matches";
import { canonicalRecordsetIpv6 } from "./designate-recordset-input";

type InterfaceDnsPort = Pick<
  Port,
  | "id"
  | "name"
  | "network_name"
  | "tenant_id"
  | "device_id"
  | "device_owner"
  | "fixed_ips"
> & { project_id?: string; dns_assignment?: Port["dns_assignment"] | null };

function addressKey(ipAddress: string) {
  return canonicalRecordsetIpv6(ipAddress) ?? ipAddress;
}

export function getInterfaceDnsRows(
  ports: readonly InterfaceDnsPort[],
  serverId: string,
  projectId: string,
) {
  const project = normalizeMutationProjectId(projectId);
  if (!project || !serverId) return [];
  const seenPorts = new Set<string>();

  return ports.flatMap((port) => {
    if (
      seenPorts.has(port.id) ||
      normalizeMutationProjectId(port.project_id ?? port.tenant_id) !==
        project ||
      port.device_id?.toLowerCase() !== serverId.toLowerCase() ||
      !port.device_owner?.startsWith("compute:")
    )
      return [];
    seenPorts.add(port.id);

    type AssignedName = { label: string; lookup?: DesignateAddressMatch };
    const addresses = new Set(
      port.fixed_ips.map(({ ip_address }) => addressKey(ip_address)),
    );
    const assignments = new Map<string, Map<string, AssignedName>>();
    const assignmentAvailable = Array.isArray(port.dns_assignment);
    for (const assignment of port.dns_assignment ?? []) {
      const address = addressKey(assignment.ip_address);
      if (!addresses.has(address)) continue;
      const fqdn = assignment.fqdn?.trim().toLowerCase();
      const label = fqdn || assignment.hostname?.trim().toLowerCase();
      if (!label) continue;
      const key = label.replace(/\.$/, "");
      const names = assignments.get(address) ?? new Map<string, AssignedName>();
      const lookup = fqdn
        ? designateAddressMatchSchema.safeParse({ name: fqdn, address }).data
        : undefined;
      if (!names.has(key) || lookup)
        names.set(key, { label: lookup?.name ?? label, lookup });
      assignments.set(address, names);
    }
    return [...addresses].map((address) => ({
      id: `${port.id}/${address}`,
      portId: port.id,
      portLabel: port.name || port.network_name || port.id,
      address,
      assignmentAvailable,
      names: [...(assignments.get(address)?.values() ?? [])],
    }));
  });
}
