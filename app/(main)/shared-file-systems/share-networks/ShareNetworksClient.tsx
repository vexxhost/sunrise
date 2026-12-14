"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Pencil, Share2, Trash2 } from "lucide-react";

import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { ShareNetworkDeleteDialog } from "@/components/SharedFileSystem/ShareNetworkLifecycleDialogs";
import { ShareNetworkMutationDialog } from "@/components/SharedFileSystem/ShareNetworkMutationDialog";
import { shareNetworksQueryOptions } from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  resourceDetailHref,
  SHARE_NETWORK_LIST_ID,
} from "@/lib/resource-detail-paths";
import type { ManilaShareNetwork } from "@/types/openstack";

type ShareNetworkAction = "edit" | "delete";

const networkName = (network: ManilaShareNetwork) =>
  network.name || "Unnamed share network";

const compactLayout: CompactTableLayout<ManilaShareNetwork> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "subnets", label: "Subnets", widthClassName: "w-24" },
  getRowLabel: networkName,
  fullWidthDetails: ["description"],
};

const columns: ColumnDef<ManilaShareNetwork>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("share-network", row.original.id)}
        value={networkName(row.original)}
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
      idResourceKind: "share-network",
    },
  },
  {
    id: "subnets",
    accessorFn: (network) => network.share_network_subnets?.length ?? 0,
    header: "Subnets",
    meta: { fieldType: "number", visible: true },
  },
  {
    accessorKey: "description",
    header: "Description",
    cell: ({ row }) => row.original.description || "-",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function ShareNetworksClient({
  projectId,
  regionId,
}: {
  projectId?: string;
  regionId?: string;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(SHARE_NETWORK_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const query = useMemo(
    () => shareNetworksQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(query);
  const [target, setTarget] = useState<ManilaShareNetwork | null>(null);
  const [action, setAction] = useState<ShareNetworkAction | null>(null);
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const refreshAfterMutation = useCallback(async () => {
    if (action === "delete") triggerRef.current = null;
    await queryClient.invalidateQueries({ queryKey: query.queryKey });
    if (target) {
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "manila", "share-network", target.id],
      });
    }
  }, [
    action,
    projectId,
    query.queryKey,
    queryClient,
    regionId,
    target,
    triggerRef,
  ]);
  const rowActions = useMemo<DataTableRowAction<ManilaShareNetwork>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setTarget(rows[0] ?? null);
          setAction("edit");
        },
        isDisabled: (rows: ManilaShareNetwork[]) => rows.length !== 1,
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setTarget(rows[0] ?? null);
          setAction("delete");
        },
        isDisabled: (rows: ManilaShareNetwork[]) => rows.length !== 1,
      },
    ],
    [triggerRef],
  );
  const closeDialog = () => {
    setTarget(null);
    setAction(null);
  };

  return (
    <section
      ref={listRef}
      id={SHARE_NETWORK_LIST_ID}
      tabIndex={-1}
      aria-label="Share networks list"
      className="scroll-mt-24"
    >
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={data}
        emptyIcon={Share2}
        getRowId={(network) => network.id}
        isRefetching={isRefetching}
        refetch={refetch}
        resourceName="share network"
        rowActions={rowActions}
      />
      {target && action === "edit" && scope ? (
        <ShareNetworkMutationDialog
          key={`${target.id}:edit`}
          network={target}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterMutation}
          onOpenChange={closeDialog}
          scope={scope}
        />
      ) : null}
      {target && action === "delete" && scope ? (
        <ShareNetworkDeleteDialog
          key={`${target.id}:delete`}
          network={target}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterMutation}
          onOpenChange={closeDialog}
          scope={scope}
        />
      ) : null}
    </section>
  );
}
