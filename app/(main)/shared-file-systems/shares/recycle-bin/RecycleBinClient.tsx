"use client";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ArchiveRestore, RefreshCw } from "lucide-react";

import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ShareMutationDialog } from "@/components/SharedFileSystem/ShareMutationDialog";
import { ShareStatusBadge } from "@/components/SharedFileSystem/ShareStatusBadge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  recycledSharesQueryOptions,
  shareQueryOptions,
  sharesQueryOptions,
} from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { canRestoreShare } from "@/lib/openstack/manila-lifecycle";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { ManilaRecycledShare } from "@/types/openstack";

const COMPACT_RECYCLE_LAYOUT: CompactTableLayout<ManilaRecycledShare> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: {
    id: "scheduled_to_be_deleted_at",
    label: "Deletes at",
    widthClassName: "w-28",
  },
  getRowLabel: (share) => share.name || "Unnamed share",
};

const columns: ColumnDef<ManilaRecycledShare>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("share", row.original.id)}
        value={row.original.name || "Unnamed share"}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: { fieldType: "string", visible: true, idResourceKind: "share" },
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
    cell: ({ row }) => <ShareStatusBadge status={row.original.status} />,
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "scheduled_to_be_deleted_at",
    header: "Scheduled deletion",
    cell: ({ row }) => {
      const timestamp = row.original.scheduled_to_be_deleted_at;
      return timestamp ? (
        <time
          dateTime={normalizeOpenStackTimestamp(timestamp)}
          className="tabular-nums"
        >
          {formatUtcTimestamp(timestamp)}
        </time>
      ) : (
        "-"
      );
    },
    meta: { fieldType: "string", visible: true },
  },
];

export function RecycleBinClient({
  regionId,
  projectId,
}: {
  regionId: string;
  projectId: string;
}) {
  const list = recycledSharesQueryOptions(regionId, projectId);
  const { data, isError, isFetching, isPending, refetch } = useQuery(list);
  const queryClient = useQueryClient();
  const listRef = useRef<HTMLElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const [target, setTarget] = useState<ManilaRecycledShare | null>(null);

  if (isPending) {
    return (
      <div
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner />
        Loading recycled shares
      </div>
    );
  }

  return (
    <section ref={listRef} tabIndex={-1} aria-label="Recycled shares list">
      {isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <MutationAlert>Could not load the share recycle bin.</MutationAlert>
          <Button
            variant="outline"
            loading={isFetching}
            onClick={() => void refetch()}
          >
            <RefreshCw />
            Retry
          </Button>
        </div>
      ) : (
        <DataTable
          compactLayout={COMPACT_RECYCLE_LAYOUT}
          columns={columns}
          data={data ?? []}
          emptyIcon={Archive}
          getRowId={(share) => share.id}
          isRefetching={isFetching}
          refetch={refetch}
          resourceName="recycled share"
          rowActions={[
            {
              label: "Restore",
              icon: ArchiveRestore,
              onClick: (shares, trigger) => {
                triggerRef.current = trigger;
                setTarget(shares[0]);
              },
              isDisabled: (shares) =>
                shares.length !== 1 || !canRestoreShare(shares[0]),
            },
          ]}
        />
      )}
      {target ? (
        <ShareMutationDialog
          key={target.id}
          action="restore"
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={async () => {
            triggerRef.current = null;
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: list.queryKey }),
              queryClient.invalidateQueries({
                queryKey: sharesQueryOptions(regionId, projectId).queryKey,
              }),
              queryClient.invalidateQueries({
                queryKey: shareQueryOptions(regionId, projectId, target.id)
                  .queryKey,
              }),
            ]);
          }}
          onOpenChange={() => setTarget(null)}
          scope={{ regionId, projectId }}
          share={target}
        />
      ) : null}
    </section>
  );
}
