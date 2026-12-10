"use client";

import { useId, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { BarChart3, Download, RefreshCw } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import type { MutationScope } from "@/lib/mutations";
import {
  parseNovaUsageRange,
  type NovaUsageRange,
  type NovaUsageRow,
} from "@/lib/openstack/nova-project-usage";
import { getNovaProjectUsage } from "@/lib/openstack/nova-project-usage-actions";
import { novaUsageCsv } from "@/lib/openstack/nova-project-usage-csv";

const measures = [
  ["hours", "Instance hours"],
  ["vcpuHours", "vCPU hours"],
  ["memoryGiBHours", "Memory GiB-hours"],
  ["localDiskGiBHours", "Local disk GiB-hours"],
] as const;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
function formatHours(hours: number) {
  return hours > 0 && hours < 0.01 ? "<0.01" : number.format(hours);
}

const columns: ColumnDef<NovaUsageRow>[] = [
  {
    accessorKey: "name",
    header: "Instance",
    cell: ({ row: { original: { id, name, ended } } }) => {
      const label = name || id;
      return ended ? (
        <div className="flex items-center gap-2">
          <span className="max-w-64 truncate" title={label}>{label}</span>
          <Badge variant="outline">Ended</Badge>
        </div>
      ) : (
        <ResourceLink
          className="block max-w-64 truncate"
          href={`/compute/instances/${id}/overview`}
          title={label}
        >
          {label}
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "flavor",
    header: "Flavor",
    cell: ({ row }) => row.original.flavor || "-",
    meta: { fieldType: "string", visible: true },
  },
  ...measures.map(([accessorKey, header]): ColumnDef<NovaUsageRow> => ({
    accessorKey,
    header,
    cell: ({ row }) => formatHours(row.original[accessorKey]),
    meta: { fieldType: "number", visible: true },
  })),
];

export function ProjectUsageClient({
  scope,
  initialRange,
  today,
}: {
  scope: MutationScope;
  initialRange: NovaUsageRange;
  today: string;
}) {
  const fromId = useId();
  const throughId = useId();
  const [form, setForm] = useState(initialRange);
  const [range, setRange] = useState(initialRange);
  const [rangeError, setRangeError] = useState("");
  const usage = useQuery({
    queryKey: [scope.regionId, scope.projectId, "nova-project-usage", range.from, range.through],
    queryFn: () => getNovaProjectUsage(scope, range),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const loadedUsage = usage.data?.ok ? usage.data : null;
  const report = loadedUsage?.data;
  const error = usage.isError ? "Could not load the usage report." :
    usage.data?.ok === false ? usage.data.error.message : "";

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseNovaUsageRange(form, new Date());
    if ("error" in parsed) {
      setRangeError(parsed.error);
      return;
    }
    setRangeError("");
    if (range.from === form.from && range.through === form.through) {
      void usage.refetch();
    } else {
      setRange(form);
    }
  }

  function downloadCsv() {
    if (!loadedUsage?.data.rows.length || usage.isFetching || error) return;
    const csv = novaUsageCsv(loadedUsage.data, loadedUsage.scope);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    const project = loadedUsage.scope.projectId.slice(0, 8).replace(/[^A-Za-z0-9-]/g, "_");
    link.href = url;
    link.download = `compute-usage-${project}-${range.from}-to-${range.through}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  return (
    <div className="min-w-0 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Compute usage</h1>
        <p className="text-sm text-muted-foreground">
          Nova resource accounting for the current project and region. Not billing or guest uptime.
        </p>
      </header>

      <form
        className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[11rem_11rem_auto] sm:justify-start"
        onSubmit={apply}
      >
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={fromId}>From (UTC)</Label>
          <Input
            id={fromId}
            type="date"
            value={form.from}
            max={today}
            required
            onChange={(event) => {
              setForm({ ...form, from: event.target.value });
              setRangeError("");
            }}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={throughId}>Through (UTC)</Label>
          <Input
            id={throughId}
            type="date"
            value={form.through}
            max={today}
            required
            onChange={(event) => {
              setForm({ ...form, through: event.target.value });
              setRangeError("");
            }}
          />
        </div>
        <Button type="submit" className="col-span-2 w-fit sm:col-span-1" loading={usage.isFetching}>
          <RefreshCw />
          Apply dates
        </Button>
      </form>

      {rangeError ? <MutationAlert>{rangeError}</MutationAlert> : null}
      {error ? <MutationAlert title="Usage unavailable">{error}</MutationAlert> : null}
      {usage.isPending ? (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Loading usage
        </div>
      ) : null}
      {report && !error ? (
        <section className="min-w-0 space-y-4" aria-label="Usage report">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              {range.from} through {range.through} (UTC)
            </h2>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!report.rows.length || usage.isFetching}
              onClick={downloadCsv}
            >
              <Download />
              Download CSV
            </Button>
          </div>
          <dl className="grid grid-cols-2 gap-4 border-y py-4 lg:grid-cols-4">
            {measures.map(([key, label]) => (
              <div key={key} className="min-w-0 space-y-1">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="break-all text-lg font-semibold tabular-nums">
                  {formatHours(report.totals[key])}
                </dd>
              </div>
            ))}
          </dl>
          {report.rows.length ? (
            <DataTable
              key={`${range.from}:${range.through}`}
              resourceName="instance usage"
              columns={columns}
              data={report.rows}
              emptyIcon={BarChart3}
              isRefetching={usage.isRefetching}
              refetch={() => void usage.refetch()}
            />
          ) : (
            <p className="text-sm text-muted-foreground">No instance usage in this date range.</p>
          )}
        </section>
      ) : null}
    </div>
  );
}
