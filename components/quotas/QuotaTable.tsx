import type { ColumnDef } from "@tanstack/react-table";
import { Gauge } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Badge } from "@/components/ui/badge";
import { quotaPercentage } from "@/lib/openstack/quota";
import {
  quotaRowState,
  type QuotaRow,
  type QuotaRowState,
} from "@/lib/openstack/quota-view";
import { quotaToneBarClasses } from "@/lib/ui-color-tokens";
import { cn } from "@/lib/utils";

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

const quotaNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function formatValue(value: number, unit?: string) {
  const formatted = quotaNumber.format(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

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

function EffectiveUsage({ row }: { row: QuotaRow }) {
  const consumed = formatValue(row.used + row.reserved, row.unit);
  const percentage = quotaPercentage(row);
  const limit =
    row.limit < 0
      ? "Unlimited"
      : row.limit === 0
        ? "Disabled"
        : formatValue(row.limit, row.unit);
  const unlimited = row.limit < 0;

  return (
    <div className="w-52 max-w-full in-data-[layout=compact]:w-auto">
      <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-xs wrap-anywhere tabular-nums">
        <span className="font-medium">{consumed}</span>
        {percentage !== null ? (
          <span className="text-muted-foreground">/</span>
        ) : null}
        <span
          className={cn(
            "text-muted-foreground",
            percentage === null && "basis-full",
          )}
        >
          {limit}
        </span>
      </div>
      {percentage !== null ? (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label={`${row.label} effective quota usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percentage)}
          aria-valuetext={`${consumed} of ${limit}`}
        >
          <div
            className={cn(
              "h-full rounded-full",
              quotaToneBarClasses[row.level],
            )}
            style={{ width: `${percentage}%` }}
          />
        </div>
      ) : unlimited ? (
        <div className="mt-2 h-1.5 rounded-full border-y border-dashed border-status-success-border bg-status-success-soft" />
      ) : null}
    </div>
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
        {formatValue(row.original.used, row.original.unit)}
      </span>
    ),
    meta: { label: "Used" },
  },
  {
    id: "reserved",
    header: () => <span className="block text-right">Reserved</span>,
    cell: ({ row }) => (
      <span className="block text-right text-muted-foreground tabular-nums in-data-[layout=compact]:text-left">
        {formatValue(row.original.reserved, row.original.unit)}
      </span>
    ),
    meta: { label: "Reserved" },
  },
  {
    id: "usage",
    header: "Effective usage",
    cell: ({ row }) => <EffectiveUsage row={row.original} />,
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
