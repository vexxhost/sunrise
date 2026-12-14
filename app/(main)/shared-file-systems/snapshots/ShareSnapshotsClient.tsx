"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Camera, Pencil, Trash2 } from "lucide-react";

import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  ShareSnapshotMutationDialog,
  type ShareSnapshotMutationKind,
} from "@/components/SharedFileSystem/ShareSnapshotMutationDialog";
import { ShareSnapshotSourceLink } from "@/components/SharedFileSystem/ShareSnapshotSourceLink";
import { ShareStatusBadge } from "@/components/SharedFileSystem/ShareStatusBadge";
import { shareSnapshotsQueryOptions } from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  canDeleteShareSnapshot,
  canEditShareSnapshot,
  isShareSnapshotTransitioning,
} from "@/lib/openstack/manila-lifecycle";
import {
  resourceDetailHref,
  SHARE_SNAPSHOT_LIST_ID,
} from "@/lib/resource-detail-paths";
import type { ManilaShareSnapshot } from "@/types/openstack";

const COMPACT_SHARE_SNAPSHOT_LAYOUT: CompactTableLayout<ManilaShareSnapshot> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (snapshot) => snapshot.name || "Unnamed snapshot",
  fullWidthDetails: ["share_id"],
};

const columns: ColumnDef<ManilaShareSnapshot>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("share-snapshot", row.original.id)}
        value={row.original.name || "Unnamed snapshot"}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: {
      fieldType: "string",
      visible: true,
      idResourceKind: "share-snapshot",
    },
  },
  {
    id: "share_id",
    accessorFn: (snapshot) => snapshot.share_name || snapshot.share_id,
    header: "Source Share",
    cell: ({ row }) => (
      <ShareSnapshotSourceLink
        shareId={row.original.share_id}
        shareName={row.original.share_name}
      />
    ),
    meta: {
      fieldType: "string",
      visible: true,
      filterValue: (snapshot) => [snapshot.share_name, snapshot.share_id],
    },
  },
  {
    accessorKey: "size",
    header: "Size",
    cell: ({ row }) => `${row.original.size} GiB`,
    meta: { fieldType: "number", visible: true },
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => (
      <ShareStatusBadge
        status={row.original.status}
        inProgress={isShareSnapshotTransitioning(row.original)}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function ShareSnapshotsClient({
  projectId,
  regionId,
}: {
  projectId?: string;
  regionId?: string;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(SHARE_SNAPSHOT_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const listQuery = useMemo(
    () => shareSnapshotsQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery({
    ...listQuery,
    refetchInterval: ({ state }) =>
      state.data?.some(isShareSnapshotTransitioning) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [action, setAction] = useState<ShareSnapshotMutationKind | null>(null);
  const [target, setTarget] = useState<ManilaShareSnapshot | null>(null);
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const openAction = useCallback(
    (
      nextAction: ShareSnapshotMutationKind,
      snapshots: ManilaShareSnapshot[],
      trigger: HTMLButtonElement | null,
    ) => {
      triggerRef.current = trigger;
      setTarget(snapshots[0] ?? null);
      setAction(nextAction);
    },
    [triggerRef],
  );
  const closeAction = useCallback(() => {
    setAction(null);
    setTarget(null);
  }, []);
  const refreshAfterAction = useCallback(
    async (deleted: boolean) => {
      if (deleted) triggerRef.current = null;
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
      if (target) {
        await queryClient.invalidateQueries({
          queryKey: [
            regionId,
            projectId,
            "manila",
            "share-snapshot",
            target.id,
          ],
        });
      }
    },
    [listQuery.queryKey, projectId, queryClient, regionId, target, triggerRef],
  );
  const rowActions = useMemo<DataTableRowAction<ManilaShareSnapshot>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => openAction("edit", rows, trigger),
        isDisabled: (rows: ManilaShareSnapshot[]) =>
          rows.length !== 1 || !canEditShareSnapshot(rows[0]),
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => openAction("delete", rows, trigger),
        isDisabled: (rows: ManilaShareSnapshot[]) =>
          rows.length !== 1 || !canDeleteShareSnapshot(rows[0]),
      },
    ],
    [openAction],
  );

  return (
    <section
      ref={listRef}
      id={SHARE_SNAPSHOT_LIST_ID}
      tabIndex={-1}
      aria-label="Share snapshots list"
      className="scroll-mt-24"
    >
      <DataTable
        compactLayout={COMPACT_SHARE_SNAPSHOT_LAYOUT}
        columns={columns}
        data={data}
        emptyIcon={Camera}
        getRowId={(snapshot) => snapshot.id}
        isRefetching={isRefetching}
        refetch={refetch}
        resourceName="share snapshot"
        rowActions={rowActions}
      />
      {action && target && scope ? (
        <ShareSnapshotMutationDialog
          key={`${action}-${target.id}`}
          action={action}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterAction}
          onOpenChange={closeAction}
          scope={scope}
          snapshot={target}
        />
      ) : null}
    </section>
  );
}
