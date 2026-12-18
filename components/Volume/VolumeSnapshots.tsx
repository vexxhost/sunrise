"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { Camera, RefreshCw } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useVolumeSnapshotPage } from "@/hooks/queries/useVolumeSnapshotPage";
import type { listCinderVolumeSnapshotPage } from "@/lib/openstack/cinder-volume-snapshot-actions";
import { resourceDetailHref, volumeSnapshotsHref } from "@/lib/resource-detail-paths";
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
  const snapshots = useVolumeSnapshotPage({ regionId, projectId }, volumeId);
  const { page, error, cursor } = snapshots;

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
          <ResourceLink
            href={volumeSnapshotsHref(volumeId)}
            prefetch={false}
            className="px-1 text-xs"
          >
            View in Snapshots
          </ResourceLink>
          {snapshots.hasNavigation ? (
            <CursorPageNavigation
              label="Snapshot pages"
              resource="snapshot"
              pageNumber={snapshots.pageNumber}
              canNext={snapshots.canNext}
              onPrevious={snapshots.previousPage}
              onNext={snapshots.nextPage}
            />
          ) : null}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh snapshots"
            title="Refresh snapshots"
            loading={snapshots.isFetching && !snapshots.loading}
            disabled={snapshots.loading}
            onClick={snapshots.refresh}
          >
            <RefreshCw aria-hidden />
          </Button>
        </div>
      </div>
      {snapshots.loading ? (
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
