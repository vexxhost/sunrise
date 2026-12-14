"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { EthernetPort, Link2 } from "lucide-react";

import { IDCell } from "@/components/DataTable/IDCell";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { CopyButton } from "@/components/ui/copy-button";
import { networkSubnetHref } from "@/lib/resource-detail-paths";
import type { Network, Port } from "@/types/openstack";
import { NetworkAddressText } from "./NetworkAddressText";

type FixedRow = Port["fixed_ips"][number] & {
  id: string;
  subnetHref?: string;
};
type PairRow = Port["allowed_address_pairs"][number] & {
  id: string;
  effectiveMac?: string;
  usesPortMac: boolean;
};

function CopyableAddress({ value, label }: { value?: string; label: string }) {
  if (!value)
    return <span className="text-xs text-muted-foreground">Not reported</span>;
  return (
    <div className="flex items-start gap-1">
      <span className="min-w-0">
        <NetworkAddressText value={value} />
      </span>
      <CopyButton
        size="icon-xs"
        value={value}
        label={label}
        className="shrink-0 text-muted-foreground"
      />
    </div>
  );
}

const fixedColumns: ColumnDef<FixedRow>[] = [
  {
    accessorKey: "ip_address",
    header: "IP address",
    cell: ({ row }) => (
      <CopyableAddress
        value={row.original.ip_address}
        label="Copy fixed IP address"
      />
    ),
  },
  {
    accessorKey: "subnet_id",
    header: "Subnet ID",
    cell: ({ row }) =>
      row.original.subnet_id ? (
        <IDCell
          value={row.original.subnet_id}
          href={row.original.subnetHref}
          copyLabel="Copy subnet ID"
          wrap
        />
      ) : (
        <span className="text-xs text-muted-foreground">Not reported</span>
      ),
  },
];

const pairColumns: ColumnDef<PairRow>[] = [
  {
    accessorKey: "ip_address",
    header: "IP address or CIDR",
    cell: ({ row }) => (
      <CopyableAddress
        value={row.original.ip_address}
        label="Copy allowed address"
      />
    ),
  },
  {
    accessorKey: "effectiveMac",
    header: "MAC address",
    cell: ({ row }) => (
      <div className="space-y-0.5">
        <CopyableAddress
          value={row.original.effectiveMac}
          label="Copy MAC address"
        />
        {row.original.usesPortMac && (
          <p className="text-xs text-muted-foreground">Port MAC</p>
        )}
      </div>
    ),
  },
];

export function PortFixedAddresses({
  port,
  network,
}: {
  port: Pick<Port, "network_id"> & Partial<Pick<Port, "fixed_ips">>;
  network: Pick<Network, "id"> & Partial<Pick<Network, "subnets">>;
}) {
  const knownSubnets = new Set(
    network.id === port.network_id ? network.subnets : [],
  );
  const rows = (port.fixed_ips ?? []).map((fixedIp) => ({
    ...fixedIp,
    id: JSON.stringify([fixedIp.subnet_id, fixedIp.ip_address]),
    subnetHref: knownSubnets.has(fixedIp.subnet_id)
      ? networkSubnetHref(network.id, fixedIp.subnet_id)
      : undefined,
  }));
  return (
    <section
      aria-labelledby="port-fixed-addresses-heading"
      className="min-w-0 space-y-3"
    >
      <h3 id="port-fixed-addresses-heading" className="text-sm font-semibold">
        Fixed addresses
      </h3>
      <RelatedResourcesTable
        columns={fixedColumns}
        data={rows}
        emptyIcon={EthernetPort}
        emptyMessage={
          port.fixed_ips == null
            ? "Fixed addresses were not reported."
            : "No fixed addresses assigned."
        }
        resourceName="fixed address"
      />
    </section>
  );
}

export function PortAllowedAddressPairs({
  port,
}: {
  port: Partial<Pick<Port, "allowed_address_pairs" | "mac_address">>;
}) {
  const rows = (port.allowed_address_pairs ?? []).map((pair) => ({
    ...pair,
    id: JSON.stringify([pair.ip_address, pair.mac_address]),
    effectiveMac: pair.mac_address || port.mac_address,
    usesPortMac: !pair.mac_address && Boolean(port.mac_address),
  }));
  return (
    <section
      aria-labelledby="port-allowed-address-pairs-heading"
      className="min-w-0 space-y-3"
    >
      <h3
        id="port-allowed-address-pairs-heading"
        className="text-sm font-semibold"
      >
        Allowed address pairs
      </h3>
      <RelatedResourcesTable
        columns={pairColumns}
        data={rows}
        emptyIcon={Link2}
        emptyMessage={
          port.allowed_address_pairs == null
            ? "Allowed address pairs were not reported."
            : "No additional address pairs allowed."
        }
        resourceName="allowed address pair"
      />
    </section>
  );
}
