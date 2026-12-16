import type { ColumnDef } from "@tanstack/react-table";
import { Gauge } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Badge } from "@/components/ui/badge";
import {
  quotaRowState,
  type QuotaRow,
  type QuotaRowState,
} from "@/lib/openstack/quota-view";
import { cn } from "@/lib/utils";
import { formatQuotaValue, QuotaUsage } from "./QuotaUsage";

export const quotaStateLabels: Record<QuotaRowState, string> = {
  normal: "Within limit",
  warning: "Warning",
  critical: "Critical",
  unlimited: "Unlimited",
  disabled: "Disabled",
};

const quotaLayout: CompactTableLayout<QuotaRow> = {
  breakpoint: "wide",
  primary: { id: "resource", label: "Resource", includeInDetails: true },
  secondary: { id: "usage", label: "Effective usage", widthClassName: "w-32" },
  getRowLabel: (row) => row.label,
};

function QuotaStateBadge({ state }: { state: QuotaRowState }) {
  return (
    <Badge
      variant={state === "critical" ? "destructive" : "outline"}
      className={cn(
        "whitespace-normal wrap-anywhere",
        state === "warning" &&
          "border-status-warning-border bg-status-warning-soft text-status-warning",
        state === "unlimited" &&
          "border-status-success-border bg-status-success-soft text-status-success",
        state === "disabled" && "text-muted-foreground",
      )}
    >
      {quotaStateLabels[state]}
    </Badge>
  );
}

const quotaColumns: ColumnDef<QuotaRow>[] = [
  {
    id: "resource",
    header: "Resource",
    cell: ({ row }) => (
      <div className="space-y-1">
        <ResourceNameCell value={row.original.label} href={row.original.href} />
        {row.original.limit >= 0 &&
        quotaRowState(row.original) !== "disabled" ? (
          <div className="hidden in-data-[compact-preview=true]:block">
            <QuotaStateBadge state={quotaRowState(row.original)} />
          </div>
        ) : null}
      </div>
    ),
  },
  {
    accessorKey: "serviceLabel",
    header: "Service",
  },
  {
    id: "used",
    header: () => <span className="block text-right">Used</span>,
    cell: ({ row }) => (
      <span className="block text-right tabular-nums in-data-[layout=compact]:text-left">
        {formatQuotaValue(row.original.used, row.original.unit)}
      </span>
    ),
    meta: { label: "Used" },
  },
  {
    id: "reserved",
    header: () => <span className="block text-right">Reserved</span>,
    cell: ({ row }) => (
      <span className="block text-right text-muted-foreground tabular-nums in-data-[layout=compact]:text-left">
        {formatQuotaValue(row.original.reserved, row.original.unit)}
      </span>
    ),
    meta: { label: "Reserved" },
  },
  {
    id: "usage",
    header: "Effective usage",
    cell: ({ row }) => <QuotaUsage metric={row.original} className="w-52 in-data-[layout=compact]:w-auto" />,
  },
  {
    id: "state",
    header: "State",
    cell: ({ row }) => <QuotaStateBadge state={quotaRowState(row.original)} />,
  },
];

export function QuotaTable({ rows }: { rows: QuotaRow[] }) {
  return (
    <RelatedResourcesTable
      columns={quotaColumns}
      data={rows.map((row) => ({ ...row, id: `${row.serviceId}:${row.id}` }))}
      emptyIcon={Gauge}
      emptyMessage="No project quotas available."
      layout={quotaLayout}
      resourceName="project quota"
    />
  );
}
