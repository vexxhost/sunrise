"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  useQueries,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import type { TableEmptyDetails } from "@/components/TableEmpty";
import { Button } from "@/components/ui/button";
import { Camera, ChevronsLeft, Trash2 } from "lucide-react";
import {
  snapshotQueryOptions,
  snapshotsQueryOptions,
} from "@/hooks/queries/useVolumes";
import { useVolumeSnapshotPage, volumeSnapshotPageKey } from "@/hooks/queries/useVolumeSnapshotPage";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import type { Snapshot } from "@/types/openstack";
import type { ColumnDef } from "@tanstack/react-table";
import { SnapshotDeleteDialog } from "@/components/Volume/SnapshotDeleteDialog";
import { SnapshotSourceVolumeLink } from "@/components/Volume/SnapshotSourceVolumeLink";
import { SnapshotStatusBadge } from "@/components/Volume/SnapshotStatusBadge";
import {
  canDeleteSnapshot,
  isSnapshotTransitioning,
  mergeSnapshotUpdates,
} from "@/lib/openstack/storage-lifecycle";
import { collectTransitionUpdates } from "@/lib/openstack/transition-poll";
import {
  resourceDetailHref,
  SNAPSHOT_LIST_ID,
} from "@/lib/resource-detail-paths";

const TRANSITION_REFETCH_INTERVAL_MS = 5_000;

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
}

export function SnapshotsClient({ regionId, projectId }: SnapshotsClientProps) {
  const queryClient = useQueryClient();
  const listOptions = useMemo(
    () => snapshotsQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(listOptions);
  const [visibleSnapshots, setVisibleSnapshots] = useState<SnapshotRow[]>([]);
  const transitioningSnapshots = useMemo(
    () => visibleSnapshots.filter(isSnapshotTransitioning),
    [visibleSnapshots],
  );
  const transitionUpdates = useQueries({
    queries: transitioningSnapshots.map((snapshot) => ({
      ...snapshotQueryOptions(regionId, projectId, snapshot.id),
      refetchInterval: TRANSITION_REFETCH_INTERVAL_MS,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
    combine: collectTransitionUpdates<Snapshot>,
  });

  useEffect(() => {
    if (transitionUpdates.hasErrors) {
      void queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
    }
    if (transitionUpdates.updates.size) {
      queryClient.setQueryData<Snapshot[]>(listOptions.queryKey, (current) =>
        current
          ? mergeSnapshotUpdates(current, transitionUpdates.updates)
          : current,
      );
    }
  }, [listOptions.queryKey, queryClient, transitionUpdates]);

  const refreshAfterDelete = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
  }, [listOptions.queryKey, queryClient]);

  return (
    <SnapshotInventory
      projectId={projectId}
      regionId={regionId}
      data={data}
      isRefetching={isRefetching}
      refresh={refetch}
      onPageRowsChange={setVisibleSnapshots}
      refreshAfterDelete={refreshAfterDelete}
    />
  );
}

export function VolumeFilteredSnapshotsClient({
  regionId,
  projectId,
  volumeId,
}: SnapshotsClientProps & { volumeId: string }) {
  const queryClient = useQueryClient();
  const scope = { regionId, projectId };
  const snapshots = useVolumeSnapshotPage(scope, volumeId);
  const { page, error, cyclic, cursor, loading } = snapshots;

  return (
    <SnapshotInventory
      projectId={projectId}
      regionId={regionId}
      data={page?.snapshots ?? []}
      isRefetching={snapshots.isFetching}
      refresh={snapshots.refresh}
      refreshAfterDelete={() => queryClient.invalidateQueries({ queryKey: volumeSnapshotPageKey(scope, volumeId) })}
      selectionScope={cursor ?? ""}
      emptyMessage={error ? "Snapshots unavailable"
        : loading ? "Loading snapshots"
        : page?.snapshots.length === 0
          ? (cursor ? "No more snapshots" : "No snapshots found for this volume")
          : undefined}
      emptyDetails={error ? { role: "alert", description: error }
        : loading ? { role: "status" } : undefined}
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
      recovery={(
        <>
          {cyclic ? <p role="alert" className="text-sm text-muted-foreground">Could not continue this snapshot list.</p> : null}
          {(error || cyclic) && cursor ? (
            <Button type="button" variant="outline" size="sm" onClick={snapshots.firstPage}>
              <ChevronsLeft aria-hidden />
              Return to first page
            </Button>
          ) : null}
        </>
      )}
    />
  );
}

function SnapshotInventory({
  regionId,
  projectId,
  data,
  isRefetching,
  refresh,
  refreshAfterDelete,
  onPageRowsChange,
  emptyMessage,
  emptyDetails,
  selectionScope,
  serverPageNavigation,
  recovery,
}: SnapshotsClientProps & {
  data: SnapshotRow[];
  isRefetching: boolean;
  refresh: () => void;
  refreshAfterDelete: () => Promise<void>;
  onPageRowsChange?: (rows: SnapshotRow[]) => void;
  emptyMessage?: string;
  emptyDetails?: TableEmptyDetails;
  selectionScope?: string;
  serverPageNavigation?: ReactNode;
  recovery?: ReactNode;
}) {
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
        isDisabled: (rows: SnapshotRow[]) =>
          rows.length === 0 ||
          rows.some((snapshot) => !canDeleteSnapshot(snapshot)),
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
        data={data}
        isRefetching={isRefetching}
        refetch={refresh}
        columns={columns}
        resourceName="snapshot"
        emptyIcon={Camera}
        rowActions={rowActions}
        getRowId={(snapshot) => snapshot.id}
        onPageRowsChange={onPageRowsChange}
        emptyMessage={emptyMessage}
        emptyDetails={emptyDetails}
        selectionScope={selectionScope}
        serverPageNavigation={serverPageNavigation}
        processServerPageLocally
      />
      {recovery}
      {deleteTargets.length ? (
        <SnapshotDeleteDialog
          snapshots={deleteTargets}
          projectId={projectId}
          regionId={regionId}
          onCloseAutoFocus={(event, deletionAccepted) => {
            if (deletionAccepted) triggerRef.current = null;
            onCloseAutoFocus(event);
          }}
          onComplete={refreshAfterDelete}
          onOpenChange={() => setDeleteTargets([])}
        />
      ) : null}
    </section>
  );
}
