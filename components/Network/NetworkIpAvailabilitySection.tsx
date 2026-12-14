"use client";

import { Fragment } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Gauge } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { Badge } from "@/components/ui/badge";
import {
  formatIpCount,
  ipCapacity,
  ipUsagePercentage,
  type IpCapacity,
} from "@/lib/openstack/neutron-ip-availability";
import type { NetworkIpAvailabilityResult } from "@/lib/openstack/neutron-ip-availability-actions";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import type { SubnetIpAvailability } from "@/types/openstack";
import { NetworkAddressText } from "./NetworkAddressText";

function CapacityValue({ value }: { value: bigint }) {
  return (
    <span className="font-mono text-xs tabular-nums wrap-anywhere">
      {formatIpCount(value)
        .split(/(?<=,)/)
        .map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
    </span>
  );
}

function UtilizationBar({ percentage }: { percentage: number }) {
  return (
    <div
      className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-label="Allocated IP address percentage"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percentage)}
    >
      <div
        className="h-full bg-primary transition-[width]"
        style={{ width: `${percentage}%` }}
      />
    </div>
  );
}

type CapacityRow = {
  id: string;
  subnet: SubnetIpAvailability;
  label: string;
  capacity: IpCapacity;
};

const capacityLayout: CompactTableLayout<CapacityRow> = {
  breakpoint: "wide",
  primary: { id: "subnet", label: "Subnet", includeInDetails: true },
  secondary: { id: "available", label: "Available", widthClassName: "w-[48%]" },
  getRowLabel: ({ label, subnet }) => `${label} (${subnet.cidr})`,
  fullWidthDetails: ["cidr"],
};

const capacityColumns: ColumnDef<CapacityRow>[] = [
  {
    id: "subnet",
    header: "Subnet",
    cell: ({ row }) => (
      <span className="block wrap-anywhere in-data-[compact-preview=true]:line-clamp-3">
        {row.original.label}
      </span>
    ),
  },
  {
    id: "cidr",
    header: "CIDR",
    cell: ({ row }) => <NetworkAddressText value={row.original.subnet.cidr} />,
  },
  {
    id: "version",
    header: "Version",
    cell: ({ row }) => `IPv${row.original.subnet.ip_version}`,
  },
  {
    id: "total",
    header: "Capacity",
    cell: ({ row }) => <CapacityValue value={row.original.capacity.total} />,
  },
  {
    id: "used",
    header: "Allocated",
    cell: ({ row }) => <CapacityValue value={row.original.capacity.used} />,
  },
  {
    id: "available",
    header: "Available",
    cell: ({ row }) => (
      <CapacityValue value={row.original.capacity.available} />
    ),
  },
];

export function NetworkIpAvailabilitySection({
  result,
  support,
}: {
  result: NetworkIpAvailabilityResult;
  support: OpenStackFeatureSupport;
}) {
  if (result.status === "restricted") {
    const confirmed = support.status === "supported";
    return (
      <section
        aria-labelledby="network-ip-capacity-heading"
        className="space-y-3"
      >
        <div className="flex items-center gap-2">
          <Gauge className="size-4 text-muted-foreground" />
          <h3
            id="network-ip-capacity-heading"
            className="text-sm font-semibold"
          >
            IP capacity
          </h3>
          <Badge variant="outline">
            {confirmed ? "Policy restricted" : "Unavailable"}
          </Badge>
        </div>
        <div className="rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
          {confirmed
            ? "IP availability is not exposed to the active OpenStack role."
            : "IP availability could not be confirmed for this cloud or active OpenStack role."}
        </div>
      </section>
    );
  }

  const { availability } = result;
  const networkCapacity = ipCapacity(availability);
  const networkPercentage = ipUsagePercentage(networkCapacity);
  const rows = availability.subnet_ip_availability.map((subnet) => ({
    id: subnet.subnet_id,
    subnet,
    label: subnet.subnet_name.trim() || subnet.subnet_id,
    capacity: ipCapacity(subnet),
  }));
  const outOfPool =
    networkCapacity.usageExceedsCapacity ||
    rows.some(({ capacity }) => capacity.usageExceedsCapacity);

  return (
    <section
      aria-labelledby="network-ip-capacity-heading"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Gauge className="size-4 text-muted-foreground" />
        <h3 id="network-ip-capacity-heading" className="text-sm font-semibold">
          IP capacity
        </h3>
        <Badge variant="outline">
          {networkPercentage.toLocaleString("en-US", {
            maximumFractionDigits: 1,
          })}
          % allocated
        </Badge>
      </div>

      <div className="@container/capacity rounded-md border">
        <div className="grid divide-y @min-[40rem]/capacity:grid-cols-3 @min-[40rem]/capacity:divide-x @min-[40rem]/capacity:divide-y-0">
          <div className="min-w-0 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">Pool capacity</p>
            <CapacityValue value={networkCapacity.total} />
          </div>
          <div className="min-w-0 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">Allocated</p>
            <CapacityValue value={networkCapacity.used} />
          </div>
          <div className="min-w-0 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">Available</p>
            <CapacityValue value={networkCapacity.available} />
          </div>
        </div>
        <div className="border-t px-3 py-2.5">
          <UtilizationBar percentage={networkPercentage} />
          {outOfPool ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Some allocated addresses are outside the reported allocation
              pools.
            </p>
          ) : null}
        </div>
      </div>

      <RelatedResourcesTable
        columns={capacityColumns}
        data={rows}
        layout={capacityLayout}
        emptyIcon={Gauge}
        emptyMessage="No subnet capacity data was reported."
        resourceName="subnet IP capacity"
      />
    </section>
  );
}
