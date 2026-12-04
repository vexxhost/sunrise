import {
  normalizeRecordsetValues,
  resolveRecordsetName,
} from "@/lib/openstack/designate-recordset-input";

export type FloatingIpPtrSnapshot = {
  name: string | null;
  ttl: number | null;
  description: string | null;
};

export function hasDesignatePtrWriterRole(roles?: readonly { name: string }[]) {
  return (
    roles?.some(({ name }) => name === "admin" || name === "member") ?? false
  );
}

export function normalizeFloatingIpPtrName(value: string) {
  return normalizeRecordsetValues("PTR", [value.trim()])?.[0] ?? null;
}

export function editableFloatingIpPtrState({
  name,
  action,
  status,
}: FloatingIpPtrSnapshot & { action: string; status: string }) {
  if (action.toUpperCase() !== "NONE") return null;
  if (status.toUpperCase() === "ACTIVE" && name) return "configured";
  if (status.toUpperCase() === "INACTIVE" && !name) return "empty";
  return null;
}

export function hasFloatingIpAllocationDns({
  dns_name,
  dns_domain,
}: {
  dns_name?: string | null;
  dns_domain?: string | null;
}) {
  return Boolean(dns_name?.trim() || dns_domain?.trim());
}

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
