"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useQueries,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Camera, Trash2 } from "lucide-react";
import {
  snapshotQueryOptions,
  snapshotsQueryOptions,
} from "@/hooks/queries/useVolumes";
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

const COMPACT_SNAPSHOT_LAYOUT: CompactTableLayout<Snapshot> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (snapshot) => snapshot.name || "Unnamed snapshot",
  fullWidthDetails: ["volume_id", "description"],
};

const columns: ColumnDef<Snapshot>[] = [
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
  const listRef = useFocusOnFragment<HTMLElement>(SNAPSHOT_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const listOptions = useMemo(
    () => snapshotsQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(listOptions);
  const [visibleSnapshots, setVisibleSnapshots] = useState<Snapshot[]>([]);
  const [deleteTargets, setDeleteTargets] = useState<Snapshot[]>([]);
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

  const rowActions = useMemo<DataTableRowAction<Snapshot>[]>(
    () => [
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setDeleteTargets(rows);
        },
        isDisabled: (rows: Snapshot[]) =>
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
      className="scroll-mt-24"
    >
      <DataTable
        compactLayout={COMPACT_SNAPSHOT_LAYOUT}
        data={data}
        isRefetching={isRefetching}
        refetch={refetch}
        columns={columns}
        resourceName="snapshot"
        emptyIcon={Camera}
        rowActions={rowActions}
        getRowId={(snapshot) => snapshot.id}
        onPageRowsChange={setVisibleSnapshots}
      />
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
