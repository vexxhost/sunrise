"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { Globe2, ListTree } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { CopyButton } from "@/components/ui/copy-button";
import type { Port } from "@/types/openstack";
import { NetworkAddressText } from "./NetworkAddressText";

type DnsAssignment = Port["dns_assignment"][number];
type DhcpOption = Port["extra_dhcp_opts"][number];
type DnsRow = DnsAssignment & { id: string };
type DhcpRow = DhcpOption & { id: string };

function ReportedValue({
  value,
  empty,
  copyLabel,
}: {
  value: string | null | undefined;
  empty: string;
  copyLabel: string;
}) {
  if (!value) {
    return (
      <span className="text-sm text-muted-foreground">
        {value === "" ? empty : "Not reported"}
      </span>
    );
  }
  return (
    <div className="flex items-start gap-1">
      <code className="min-w-0 text-xs whitespace-pre-wrap wrap-anywhere">
        {value}
      </code>
      <CopyButton
        value={value}
        label={copyLabel}
        size="icon-xs"
        className="shrink-0 text-muted-foreground"
      />
    </div>
  );
}

const dnsLayout: CompactTableLayout<DnsRow> = {
  primary: { id: "hostname", label: "Hostname", includeInDetails: true },
  secondary: {
    id: "ip_address",
    label: "IP address",
    widthClassName: "w-[44%]",
  },
  getRowLabel: ({ hostname, ip_address }) =>
    hostname && ip_address
      ? `${hostname} (${ip_address})`
      : hostname || ip_address || "DNS assignment",
  fullWidthDetails: ["fqdn"],
};

const dnsColumns: ColumnDef<DnsRow>[] = [
  {
    accessorKey: "hostname",
    header: "Hostname",
    cell: ({ row }) => (
      <span className="block wrap-anywhere in-data-[compact-preview=true]:line-clamp-3">
        {row.original.hostname || "Not reported"}
      </span>
    ),
  },
  {
    accessorKey: "ip_address",
    header: "IP address",
    cell: ({ row }) =>
      row.original.ip_address ? (
        <NetworkAddressText value={row.original.ip_address} />
      ) : (
        "Not reported"
      ),
  },
  {
    accessorKey: "fqdn",
    header: "FQDN",
    cell: ({ row }) => (
      <ReportedValue
        value={row.original.fqdn}
        empty="Not reported"
        copyLabel="Copy FQDN"
      />
    ),
  },
];

const dhcpLayout: CompactTableLayout<DhcpRow> = {
  primary: { id: "opt_name", label: "Option", includeInDetails: true },
  secondary: { id: "ip_version", label: "IP version", widthClassName: "w-20" },
  getRowLabel: (option) => `${option.opt_name} (IPv${option.ip_version ?? 4})`,
  fullWidthDetails: ["opt_value"],
};

const dhcpColumns: ColumnDef<DhcpRow>[] = [
  {
    accessorKey: "opt_name",
    header: "Option",
    cell: ({ row }) => (
      <code className="block text-xs wrap-anywhere in-data-[compact-preview=true]:line-clamp-3">
        {row.original.opt_name}
      </code>
    ),
  },
  {
    accessorKey: "ip_version",
    header: "IP version",
    cell: ({ row }) => `IPv${row.original.ip_version ?? 4}`,
  },
  {
    accessorKey: "opt_value",
    header: "Value",
    cell: ({ row }) => (
      <ReportedValue
        value={row.original.opt_value}
        empty="Empty value"
        copyLabel="Copy DHCP option value"
      />
    ),
  },
];

export function PortDnsAssignments({
  assignments,
}: {
  assignments?: DnsAssignment[];
}) {
  const rows = (assignments ?? []).map((assignment) => ({
    ...assignment,
    id: JSON.stringify([
      assignment.ip_address,
      assignment.fqdn,
      assignment.hostname,
    ]),
  }));
  return (
    <section
      aria-labelledby="port-dns-assignments-heading"
      className="space-y-3"
    >
      <h3 id="port-dns-assignments-heading" className="text-sm font-semibold">
        DNS assignments
      </h3>
      <RelatedResourcesTable
        columns={dnsColumns}
        data={rows}
        layout={dnsLayout}
        emptyIcon={Globe2}
        emptyMessage="No DNS assignments reported."
        resourceName="DNS assignment"
      />
    </section>
  );
}

export function PortExtraDhcpOptions({ options }: { options?: DhcpOption[] }) {
  const rows = (options ?? []).map((option) => ({
    ...option,
    id: JSON.stringify([option.ip_version ?? 4, option.opt_name]),
  }));
  return (
    <section aria-labelledby="port-dhcp-options-heading" className="space-y-3">
      <h3 id="port-dhcp-options-heading" className="text-sm font-semibold">
        Extra DHCP options
      </h3>
      <RelatedResourcesTable
        columns={dhcpColumns}
        data={rows}
        layout={dhcpLayout}
        emptyIcon={ListTree}
        emptyMessage="No extra DHCP options configured."
        resourceName="extra DHCP option"
      />
    </section>
  );
}
