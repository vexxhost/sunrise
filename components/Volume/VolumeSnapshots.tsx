"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Camera, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { listCinderVolumeSnapshotPage } from "@/lib/openstack/cinder-volume-snapshot-actions";
import { isSnapshotTransitioning } from "@/lib/openstack/storage-lifecycle";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { SnapshotStatusBadge } from "./SnapshotStatusBadge";

type SnapshotPage = Extract<
  Awaited<ReturnType<typeof listCinderVolumeSnapshotPage>>,
  { ok: true }
>["data"];
type SnapshotRow = SnapshotPage["snapshots"][number];

const layout: CompactTableLayout<SnapshotRow> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: ({ name }) => name || "Unnamed snapshot",
};

const columns: ColumnDef<SnapshotRow>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("instance-snapshot", row.original.id)}
        value={row.original.name || "Unnamed snapshot"}
      />
    ),
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <SnapshotStatusBadge snapshot={row.original} />,
  },
  {
    accessorKey: "size",
    header: "Size",
    cell: ({ row }) => `${row.original.size} GiB`,
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age" },
  },
];

export function VolumeSnapshots({
  regionId,
  projectId,
  volumeId,
}: {
  regionId: string;
  projectId: string;
  volumeId: string;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const query = useQuery({
    queryKey: [regionId, projectId, "volume-snapshots", volumeId, cursor],
    queryFn: () =>
      listCinderVolumeSnapshotPage({ regionId, projectId }, volumeId, cursor),
    refetchInterval: ({ state }) =>
      state.data?.ok && state.data.data.snapshots.some(isSnapshotTransitioning)
        ? 5_000
        : false,
    retry: false,
  });
  const page = query.data?.ok ? query.data.data : undefined;
  const error = query.isError
    ? "Could not load volume snapshots."
    : query.data && !query.data.ok
      ? query.data.error.message
      : null;
  const next = page?.nextCursor;
  const canAdvance = Boolean(
    next && !history.includes(next) && !query.isFetching,
  );

  return (
    <section
      aria-labelledby="volume-snapshots-heading"
      className="min-w-0 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="volume-snapshots-heading" className="text-sm font-semibold">
          Snapshots
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {next || history.length ? (
            <nav
              aria-label="Snapshot pages"
              className="flex items-center gap-2"
            >
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Previous snapshot page"
                title="Previous snapshot page"
                aria-disabled={!history.length}
                className="aria-disabled:opacity-50"
                onClick={() =>
                  history.length &&
                  setHistory((previous) => previous.slice(0, -1))
                }
              >
                <ChevronLeft aria-hidden />
              </Button>
              <span
                aria-live="polite"
                className="min-w-12 text-center text-xs tabular-nums text-muted-foreground"
              >
                Page {history.length + 1}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Next snapshot page"
                title="Next snapshot page"
                aria-disabled={!canAdvance}
                className="aria-disabled:opacity-50"
                onClick={() =>
                  canAdvance &&
                  next &&
                  setHistory((previous) => [...previous, next])
                }
              >
                <ChevronRight aria-hidden />
              </Button>
            </nav>
          ) : null}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh snapshots"
            title="Refresh snapshots"
            loading={query.isFetching && !query.isPending}
            disabled={query.isPending}
            onClick={() => void query.refetch()}
          >
            <RefreshCw aria-hidden />
          </Button>
        </div>
      </div>
      {query.isPending ? (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md border p-3 text-sm text-muted-foreground"
        >
          <Spinner className="size-4" aria-hidden />
          Loading snapshots
        </p>
      ) : error ? (
        <MutationAlert title="Snapshots unavailable">{error}</MutationAlert>
      ) : page ? (
        <RelatedResourcesTable
          columns={columns}
          data={page.snapshots}
          emptyIcon={Camera}
          emptyMessage={
            cursor ? "No more snapshots." : "No snapshots for this volume."
          }
          layout={layout}
          resourceName="volume snapshot"
        />
      ) : null}
    </section>
  );
}
