"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { MessageSquareWarning, Trash2 } from "lucide-react";

import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  formatUserMessageResourceType,
  UserMessageResourceLink,
} from "@/components/SharedFileSystem/UserMessageResourceLink";
import { UserMessageDeleteDialog } from "@/components/SharedFileSystem/UserMessageDeleteDialog";
import { UserMessageLevelBadge } from "@/components/SharedFileSystem/UserMessageLevelBadge";
import { userMessagesQueryOptions } from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  resourceDetailHref,
  USER_MESSAGE_LIST_ID,
} from "@/lib/resource-detail-paths";
import type { ManilaUserMessage } from "@/types/openstack";

const compactLayout: CompactTableLayout<ManilaUserMessage> = {
  primary: { id: "user_message", label: "Message", includeInDetails: true },
  secondary: { id: "message_level", label: "Level", widthClassName: "w-20" },
  getRowLabel: (message) => message.id,
  fullWidthDetails: ["resource_id", "request_id"],
};

const columns: ColumnDef<ManilaUserMessage>[] = [
  {
    accessorKey: "id",
    header: "ID",
    enableHiding: false,
    meta: {
      fieldType: "string",
      visible: true,
      monospace: true,
      idResourceKind: "user-message",
    },
  },
  {
    accessorKey: "message_level",
    header: "Level",
    cell: ({ row }) => (
      <UserMessageLevelBadge level={row.original.message_level} />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "resource_type",
    header: "Resource Type",
    cell: ({ row }) =>
      formatUserMessageResourceType(row.original.resource_type),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "resource_id",
    header: "Resource ID",
    cell: ({ row }) => <UserMessageResourceLink message={row.original} />,
    meta: { fieldType: "string", visible: true, monospace: true },
  },
  {
    accessorKey: "user_message",
    header: "User Message",
    cell: ({ row }) => {
      const text = row.original.user_message?.trim() || "No message text";
      return (
        <ResourceLink
          href={resourceDetailHref("user-message", row.original.id)}
          prefetch={false}
          className="block w-fit min-w-0 max-w-2xl font-normal"
          title={text}
        >
          <span className="block whitespace-pre-wrap wrap-anywhere not-in-data-[layout=compact]:line-clamp-2 in-data-[compact-preview=true]:line-clamp-3">
            {text}
          </span>
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
  {
    accessorKey: "expires_at",
    header: "Expires",
    meta: { fieldType: "date", visible: false },
  },
  {
    accessorKey: "request_id",
    header: "Request ID",
    meta: { fieldType: "string", visible: false, monospace: true },
  },
  {
    accessorKey: "action_id",
    header: "Action ID",
    meta: { fieldType: "string", visible: false, monospace: true },
  },
  {
    accessorKey: "detail_id",
    header: "Detail ID",
    meta: { fieldType: "string", visible: false, monospace: true },
  },
];

export function UserMessagesClient({
  projectId,
  regionId,
}: {
  projectId?: string;
  regionId?: string;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(USER_MESSAGE_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const query = useMemo(
    () => userMessagesQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(query);
  const [targets, setTargets] = useState<ManilaUserMessage[]>([]);
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const closeDialog = useCallback(() => setTargets([]), []);
  const refreshAfterDelete = useCallback(
    async (deletedMessages: ManilaUserMessage[]) => {
      triggerRef.current = null;
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
      await Promise.all(
        deletedMessages.map((message) =>
          queryClient.invalidateQueries({
            queryKey: [
              regionId,
              projectId,
              "manila",
              "user-message",
              message.id,
            ],
          }),
        ),
      );
    },
    [projectId, query.queryKey, queryClient, regionId, triggerRef],
  );
  const rowActions = useMemo<DataTableRowAction<ManilaUserMessage>[]>(
    () => [
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setTargets(rows);
        },
        isDisabled: (rows: ManilaUserMessage[]) => rows.length === 0,
      },
    ],
    [triggerRef],
  );

  return (
    <section
      ref={listRef}
      id={USER_MESSAGE_LIST_ID}
      tabIndex={-1}
      aria-label="User messages list"
      className="scroll-mt-24"
    >
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={data}
        emptyIcon={MessageSquareWarning}
        getRowId={(message) => message.id}
        isRefetching={isRefetching}
        refetch={refetch}
        resourceName="user message"
        rowActions={rowActions}
      />
      {targets.length > 0 && scope ? (
        <UserMessageDeleteDialog
          key={targets.map((message) => message.id).join(":")}
          messages={targets}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterDelete}
          onOpenChange={closeDialog}
          scope={scope}
        />
      ) : null}
    </section>
  );
}
