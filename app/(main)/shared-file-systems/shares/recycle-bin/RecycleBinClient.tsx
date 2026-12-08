"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ArchiveRestore, RefreshCw } from "lucide-react";

import { DataTable } from "@/components/DataTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ShareMutationDialog } from "@/components/SharedFileSystem/ShareMutationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  recycledSharesQueryOptions,
  shareQueryOptions,
  sharesQueryOptions,
} from "@/hooks/queries/useManila";
import {
  canRestoreShare,
  formatManilaStatus,
  shareStatusVariant,
} from "@/lib/openstack/manila-lifecycle";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { ManilaRecycledShare } from "@/types/openstack";

const columns: ColumnDef<ManilaRecycledShare>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceLink
        href={resourceDetailHref("share", row.original.id)}
        className="break-all"
      >
        {row.original.name || "Unnamed share"}
      </ResourceLink>
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: { fieldType: "string", visible: true },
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
      <Badge variant={shareStatusVariant(row.original.status)}>
        {formatManilaStatus(row.original.status)}
      </Badge>
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "scheduled_to_be_deleted_at",
    header: "Scheduled deletion",
    cell: ({ row }) =>
      formatUtcTimestamp(row.original.scheduled_to_be_deleted_at),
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
    <>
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
              onClick: (shares) => setTarget(shares[0]),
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
          onComplete={async () => {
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
    </>
  );
}
