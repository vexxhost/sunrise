"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Boxes, RefreshCw, Trash2 } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ResourceLinkScope } from "@/lib/resource-link-scope";
import type { NovaServerGroup } from "@/lib/openstack/nova-server-group-actions";
import {
  novaServerGroupHref,
  novaServerGroupPolicyLabel,
} from "@/lib/openstack/nova-server-groups";
import { serverGroupsQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { SERVER_GROUP_LIST_ID } from "@/lib/resource-detail-paths";
import {
  CreateServerGroupDialog,
  DeleteServerGroupDialog,
} from "./ServerGroupDialogs";

const serverGroupColumns = (scope: ResourceLinkScope): ColumnDef<NovaServerGroup>[] => [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceLink href={novaServerGroupHref(row.original.id, scope)} prefetch={false}>
        {row.original.name}
      </ResourceLink>
    ),
    meta: { fieldType: "string" },
  },
  { accessorKey: "id", header: "ID", meta: { fieldType: "string" } },
  {
    accessorKey: "policy",
    header: "Placement Policy",
    cell: ({ row }) => novaServerGroupPolicyLabel(row.original.policy),
    meta: { fieldType: "string" },
  },
  {
    id: "members",
    accessorFn: (group) => group.members.length,
    header: "Members",
    meta: { fieldType: "number" },
  },
  {
    id: "max-members-per-host",
    accessorFn: (group) =>
      group.policy === "anti-affinity"
        ? (group.rules.max_server_per_host ?? 1)
        : undefined,
    header: "Max Members per Host",
    cell: ({ getValue }) => getValue<number | undefined>() ?? "-",
    meta: { fieldType: "number" },
  },
];

export function ServerGroupsClient({ scope }: { scope: ResourceLinkScope }) {
  const columns = useMemo(() => serverGroupColumns(scope), [scope]);
  const query = useQuery(serverGroupsQueryOptions(scope));
  const headingRef =
    useFocusOnFragment<HTMLHeadingElement>(SERVER_GROUP_LIST_ID);
  const getFocusFallback = () => headingRef.current;
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const [deleteTarget, setDeleteTarget] = useState<NovaServerGroup | null>(
    null,
  );
  const result = query.data;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1
          ref={headingRef}
          id={SERVER_GROUP_LIST_ID}
          tabIndex={-1}
          className="text-2xl font-semibold"
        >
          Server Groups
        </h1>
        {result?.ok ? (
          <CreateServerGroupDialog
            scope={scope}
            getFocusFallback={getFocusFallback}
          />
        ) : null}
      </div>
      {result?.ok ? (
        <DataTable
          columns={columns}
          data={result.data}
          resourceName="server groups"
          emptyIcon={Boxes}
          getRowId={(group) => group.id}
          isRefetching={query.isRefetching}
          refetch={() => void query.refetch()}
          rowActions={[
            {
              label: "Delete",
              variant: "destructive",
              icon: Trash2,
              isDisabled: (rows) => rows.length !== 1,
              onClick: (rows, trigger) => {
                if (rows.length !== 1) return;
                triggerRef.current = trigger;
                setDeleteTarget(rows[0]);
              },
            },
          ]}
        />
      ) : query.isPending ? (
        <div
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner /> Loading server groups...
        </div>
      ) : (
        <div className="space-y-3">
          <MutationAlert>
            {result?.error.message ?? "Could not load server groups."}
          </MutationAlert>
          <Button
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw /> Retry
          </Button>
        </div>
      )}
      {deleteTarget ? (
        <DeleteServerGroupDialog
          key={deleteTarget.id}
          scope={scope}
          group={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onCloseAutoFocus={onCloseAutoFocus}
          onDeleted={() => {
            triggerRef.current = null;
          }}
        />
      ) : null}
    </div>
  );
}
