"use client";

import { useCallback, useMemo, useState } from "react";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Archive,
  FolderTree,
  Lock,
  Pencil,
  Scaling,
  Trash2,
} from "lucide-react";

import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  ShareMutationDialog,
  type ShareMutationKind,
} from "@/components/SharedFileSystem/ShareMutationDialog";
import { ShareStatusBadge } from "@/components/SharedFileSystem/ShareStatusBadge";
import { Badge } from "@/components/ui/badge";
import {
  recycledSharesQueryOptions,
  shareDeletionLocksQueryOptions,
  shareNetworksQueryOptions,
  sharesQueryOptions,
} from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  canDeleteShare,
  canEditShare,
  canRecycleShare,
  canResizeShare,
  isShareTransitioning,
} from "@/lib/openstack/manila-lifecycle";
import { resourceDetailHref, SHARE_LIST_ID } from "@/lib/resource-detail-paths";
import type { ManilaShare } from "@/types/openstack";

type ShareRow = ManilaShare & { deletionLocked: boolean };

const COMPACT_SHARE_LAYOUT: CompactTableLayout<ShareRow> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (share) => share.name || "Unnamed share",
  fullWidthDetails: ["share_network"],
};

const columns: ColumnDef<ShareRow>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ResourceNameCell
            href={resourceDetailHref("share", row.original.id)}
            value={row.original.name || "Unnamed share"}
          />
          {row.original.deletionLocked ? (
            <Badge variant="outline" title="Deletion locked">
              <Lock aria-hidden="true" />
              <span className="in-data-[compact-preview=true]:sr-only">
                Deletion locked
              </span>
            </Badge>
          ) : null}
        </div>
        {row.original.share_proto && (
          <span className="mt-1 hidden text-xs text-muted-foreground in-data-[compact-preview=true]:block">
            {row.original.share_proto}
          </span>
        )}
      </div>
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: {
      fieldType: "string",
      visible: true,
      idResourceKind: "share",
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
        inProgress={isShareTransitioning(row.original)}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "share_proto",
    header: "Protocol",
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "share_type",
    accessorFn: (share) => share.share_type_name || share.share_type,
    header: "Share Type",
    cell: ({ row }) =>
      row.original.share_type_name || row.original.share_type || "-",
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "share_network",
    accessorFn: (share) =>
      share.share_network_name || share.share_network_id || "",
    header: "Share Network",
    cell: ({ row }) =>
      row.original.share_network_id ? (
        <ResourceLink
          href={resourceDetailHref(
            "share-network",
            row.original.share_network_id,
          )}
          prefetch={false}
          title={row.original.share_network_id}
        >
          {row.original.share_network_name || row.original.share_network_id}
        </ResourceLink>
      ) : (
        "-"
      ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "availability_zone",
    header: "Availability Zone",
    cell: ({ row }) => row.original.availability_zone || "-",
    meta: { fieldType: "string", visible: false },
  },
  {
    accessorKey: "is_public",
    header: "Visibility",
    cell: ({ row }) => (row.original.is_public ? "Public" : "Project only"),
    meta: { fieldType: "boolean", visible: true },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function SharesClient({
  projectId,
  regionId,
  recycleBinAvailable,
  locksAvailable,
}: {
  projectId?: string;
  regionId?: string;
  recycleBinAvailable: boolean;
  locksAvailable: boolean;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(SHARE_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const listQuery = useMemo(
    () => sharesQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery({
    ...listQuery,
    refetchInterval: ({ state }) =>
      state.data?.some(isShareTransitioning) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const networksQuery = useQuery({
    ...shareNetworksQueryOptions(regionId, projectId),
    retry: false,
  });
  const lockOptions = shareDeletionLocksQueryOptions(regionId, projectId);
  const locksQuery = useQuery({
    ...lockOptions,
    enabled: lockOptions.enabled && locksAvailable,
  });
  const checkingLocks = locksAvailable && locksQuery.isPending;
  const tableData = useMemo(() => {
    const lockedIds = new Set(locksQuery.data?.map((lock) => lock.resource_id));
    const networkNames = new Map(
      (networksQuery.data ?? []).map((network) => [
        network.id,
        network.name || network.id,
      ]),
    );
    return data.map((share) => ({
      ...share,
      deletionLocked: lockedIds.has(share.id),
      share_network_name:
        share.share_network_name ||
        (share.share_network_id
          ? networkNames.get(share.share_network_id)
          : undefined),
    }));
  }, [data, locksQuery.data, networksQuery.data]);
  const [action, setAction] = useState<ShareMutationKind | null>(null);
  const [target, setTarget] = useState<ManilaShare | null>(null);
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const openAction = useCallback(
    (
      nextAction: ShareMutationKind,
      shares: ShareRow[],
      trigger: HTMLButtonElement | null,
    ) => {
      triggerRef.current = trigger;
      setTarget(shares[0] ?? null);
      setAction(nextAction);
    },
    [triggerRef],
  );
  const closeAction = useCallback(() => {
    setAction(null);
    setTarget(null);
  }, []);
  const refreshAfterAction = useCallback(
    async (removed: boolean) => {
      if (removed) triggerRef.current = null;
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
      if (action === "recycle") {
        await queryClient.invalidateQueries({
          queryKey: recycledSharesQueryOptions(regionId, projectId).queryKey,
        });
      }
      if (target) {
        await queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "manila", "share", target.id],
        });
      }
    },
    [
      action,
      listQuery.queryKey,
      projectId,
      queryClient,
      regionId,
      target,
      triggerRef,
    ],
  );
  const rowActions = useMemo<DataTableRowAction<ShareRow>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => openAction("edit", rows, trigger),
        isDisabled: (rows: ShareRow[]) =>
          rows.length !== 1 || !canEditShare(rows[0]),
      },
      {
        label: "Resize",
        icon: Scaling,
        onClick: (rows, trigger) => openAction("resize", rows, trigger),
        isDisabled: (rows: ShareRow[]) =>
          rows.length !== 1 || !canResizeShare(rows[0]),
      },
      ...(recycleBinAvailable
        ? [
            {
              label: "Move to recycle bin",
              icon: Archive,
              onClick: (rows: ShareRow[], trigger: HTMLButtonElement | null) =>
                openAction("recycle", rows, trigger),
              isDisabled: (rows: ShareRow[]) =>
                checkingLocks ||
                rows.length !== 1 ||
                rows[0].deletionLocked ||
                !canRecycleShare(rows[0]),
            },
          ]
        : []),
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => openAction("delete", rows, trigger),
        isDisabled: (rows: ShareRow[]) =>
          checkingLocks ||
          rows.length !== 1 ||
          rows[0].deletionLocked ||
          !canDeleteShare(rows[0]),
      },
    ],
    [checkingLocks, openAction, recycleBinAvailable],
  );

  return (
    <section
      ref={listRef}
      id={SHARE_LIST_ID}
      tabIndex={-1}
      aria-label="Shares list"
      className="scroll-mt-24"
    >
      <DataTable
        compactLayout={COMPACT_SHARE_LAYOUT}
        columns={columns}
        data={tableData}
        emptyIcon={FolderTree}
        getRowId={(share) => share.id}
        isRefetching={
          isRefetching || (locksAvailable && locksQuery.isRefetching)
        }
        refetch={() => {
          void refetch();
          if (locksAvailable) void locksQuery.refetch();
        }}
        resourceName="share"
        rowActions={rowActions}
      />
      {action && target && scope ? (
        <ShareMutationDialog
          key={`${action}-${target.id}`}
          action={action}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterAction}
          onOpenChange={closeAction}
          scope={scope}
          share={target}
        />
      ) : null}
    </section>
  );
}
