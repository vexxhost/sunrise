"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Button } from "@/components/ui/button";
import { Camera, ChevronsLeft, Trash2 } from "lucide-react";
import { useCinderSnapshotPage, snapshotPagesKey } from "@/hooks/queries/useCinderSnapshotPage";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import type { Snapshot } from "@/types/openstack";
import type { ColumnDef } from "@tanstack/react-table";
import { SnapshotDeleteDialog } from "@/components/Volume/SnapshotDeleteDialog";
import { SnapshotSourceVolumeLink } from "@/components/Volume/SnapshotSourceVolumeLink";
import { SnapshotStatusBadge } from "@/components/Volume/SnapshotStatusBadge";
import { canDeleteSnapshot } from "@/lib/openstack/storage-lifecycle";
import type { CinderSnapshotFilters } from "@/lib/openstack/cinder-snapshot-filter";
import {
  resourceDetailHref,
  SNAPSHOT_LIST_ID,
} from "@/lib/resource-detail-paths";

type SnapshotRow = Pick<Snapshot, "id" | "volume_id" | "size" | "status" | "created_at"> & {
  name?: string | null;
  description?: string | null;
};

const COMPACT_SNAPSHOT_LAYOUT: CompactTableLayout<SnapshotRow> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (snapshot) => snapshot.name || "Unnamed snapshot",
  fullWidthDetails: ["volume_id", "description"],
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
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: {
      idResourceKind: "instance-snapshot",
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "volume_id",
    header: "Source volume",
    meta: {
      monospace: true,
      fieldType: "string",
      visible: true,
    },
    cell: ({ row }) => (
      <SnapshotSourceVolumeLink volumeId={row.original.volume_id} />
    ),
  },
  {
    accessorKey: "size",
    header: "Size",
    cell: ({ row }) => `${row.original.size} GiB`,
    meta: {
      fieldType: "number",
      visible: true,
    },
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <SnapshotStatusBadge snapshot={row.original} />,
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: {
      fieldType: "date",
      dateDisplay: "age",
      visible: true,
    },
  },
  {
    accessorKey: "description",
    header: "Description",
    cell: ({ row }) => row.original.description || "-",
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
];

interface SnapshotsClientProps {
  regionId?: string;
  projectId?: string;
  filters: CinderSnapshotFilters;
}

export function SnapshotsClient({ regionId, projectId, filters }: SnapshotsClientProps) {
  const queryClient = useQueryClient();
  const scope = { regionId, projectId };
  const snapshots = useCinderSnapshotPage(scope, filters, { restoreOnBack: true });
  const { page, error, cyclic, cursor, loading } = snapshots;
  const noMatches = cursor ? "No more snapshots"
    : filters.name || filters.status ? "No snapshots match these filters"
    : filters.volumeId ? "No snapshots found for this volume" : undefined;
  const listRef = useFocusOnFragment<HTMLElement>(SNAPSHOT_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() => listRef.current);
  const [deleteTargets, setDeleteTargets] = useState<SnapshotRow[]>([]);
  const rowActions = useMemo<DataTableRowAction<SnapshotRow>[]>(
    () => [
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setDeleteTargets(rows);
        },
        getDisabledReason: (rows) => {
          const blocked = rows.find((snapshot) => !canDeleteSnapshot(snapshot));
          if (!blocked) return;
          const reason = "Only available or failed snapshots can be deleted.";
          return rows.length === 1 ? reason : `${blocked.name || "Unnamed snapshot"}: ${reason}`;
        },
      },
    ],
    [triggerRef],
  );

  return (
    <section
      ref={listRef}
      id={SNAPSHOT_LIST_ID}
      tabIndex={-1}
      aria-label="Snapshots list"
      className="scroll-mt-24 space-y-3"
    >
      <DataTable
        compactLayout={COMPACT_SNAPSHOT_LAYOUT}
        data={page?.snapshots ?? []}
        isRefetching={snapshots.isFetching}
        refetch={snapshots.refresh}
        columns={columns}
        resourceName="snapshot"
        emptyIcon={Camera}
        rowActions={rowActions}
        getRowId={(snapshot) => snapshot.id}
        emptyMessage={error ? "Snapshots unavailable"
          : loading ? "Loading snapshots"
          : page?.snapshots.length === 0 ? noMatches : undefined}
        emptyDetails={error ? { role: "alert", description: error }
          : loading ? { role: "status" } : undefined}
        selectionScope={cursor ?? ""}
        serverPageNavigation={snapshots.hasNavigation ? (
          <CursorPageNavigation
            label="Snapshot pages"
            resource="snapshot"
            pageNumber={snapshots.pageNumber}
            canNext={snapshots.canNext}
            onPrevious={snapshots.previousPage}
            onNext={snapshots.nextPage}
          />
        ) : null}
        processServerPageLocally
      />
      {cyclic ? <p role="alert" className="text-sm text-muted-foreground">Could not continue this snapshot list.</p> : null}
      {(error || cyclic) && cursor ? (
        <Button type="button" variant="outline" size="sm" onClick={snapshots.firstPage}>
          <ChevronsLeft aria-hidden />
          Return to first page
        </Button>
      ) : null}
      {deleteTargets.length ? (
        <SnapshotDeleteDialog
          snapshots={deleteTargets}
          projectId={projectId}
          regionId={regionId}
          onCloseAutoFocus={(event, deletionAccepted) => {
            if (deletionAccepted) triggerRef.current = null;
            onCloseAutoFocus(event);
          }}
          onComplete={() => queryClient.invalidateQueries({ queryKey: snapshotPagesKey(scope) })}
          onOpenChange={() => setDeleteTargets([])}
        />
      ) : null}
    </section>
  );
}
