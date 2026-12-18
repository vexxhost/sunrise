"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronsLeft, MessageSquare } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Button } from "@/components/ui/button";
import { listCinderMessagePage } from "@/lib/openstack/cinder-message-read-actions";
import type { CinderMessageResourceType } from "@/lib/openstack/cinder-message-filter";
import type { CinderMessage } from "@/lib/openstack/cinder-messages";
import { cinderMessageResourceLabel } from "@/lib/openstack/storage-status";
import { cinderMessageHref } from "@/lib/resource-detail-paths";
import { useCinderMessagePages } from "./CinderMessagePagination";

function messageText(message: CinderMessage) {
  return message.user_message?.trim() || "No details reported";
}

function messageColumns(search?: string, resourceType?: CinderMessageResourceType | null): ColumnDef<CinderMessage>[] {
  return [
    {
      id: "message",
      accessorFn: messageText,
      header: "Message",
      cell: ({ row }) => (
        <ResourceNameCell
          href={cinderMessageHref(row.original.id, search, resourceType)}
          value={messageText(row.original)}
        />
      ),
    },
    {
      id: "resource_type",
      accessorFn: ({ resource_type }) =>
        cinderMessageResourceLabel(resource_type) ?? "Not reported",
      header: "Resource type",
    },
    {
      accessorKey: "request_id",
      header: "Request ID",
      cell: ({ row }) =>
        row.original.request_id ? (
          <IDCell
            value={row.original.request_id}
            wrap="compact"
            copyLabel="Copy request ID"
          />
        ) : (
          "Not reported"
        ),
    },
    {
      accessorKey: "created_at",
      header: "Age",
      meta: { fieldType: "date", dateDisplay: "age" },
    },
  ];
}

const compactLayout: CompactTableLayout<CinderMessage> = {
  primary: { id: "message", label: "Message", includeInDetails: true },
  secondary: { id: "created_at", label: "Age", widthClassName: "w-24" },
  getRowLabel: messageText,
};

export function CinderMessagesClient({
  regionId,
  projectId,
  search,
  resourceType,
}: {
  regionId: string;
  projectId: string;
  search?: string;
  resourceType: CinderMessageResourceType | null;
}) {
  const { history, setHistory } = useCinderMessagePages();
  const cursor = history.at(-1) ?? null;
  const columns = useMemo(() => messageColumns(search, resourceType), [search, resourceType]);
  const query = useQuery({
    queryKey: [regionId, projectId, "cinder-messages", search, resourceType, cursor],
    queryFn: () =>
      listCinderMessagePage({ regionId, projectId }, search ?? null, cursor, resourceType),
    retry: false,
  });
  const page = !query.isError && query.data?.ok ? query.data.data : null;
  const error = query.isError
    ? "Could not load Block Storage messages. Try again shortly."
    : query.data && !query.data.ok
      ? query.data.error.message
      : null;
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));
  const canNext = Boolean(next && !cyclic && !query.isFetching);

  return (
    <section aria-label="Block Storage messages" className="space-y-3">
      <DataTable
        compactLayout={compactLayout}
        columns={columns}
        data={page?.messages ?? []}
        getRowId={({ id }) => id}
        resourceName="message"
        emptyIcon={MessageSquare}
        emptyMessage={
          error
            ? "Messages unavailable"
            : query.isPending
              ? "Loading messages"
              : (search || resourceType) && page?.messages.length === 0
                ? (resourceType ? "No messages match these filters" : "No messages match this ID")
                : undefined
        }
        emptyDetails={
          error
            ? { role: "alert", description: error }
            : query.isPending
              ? { role: "status" }
              : undefined
        }
        isRefetching={query.isFetching}
        refetch={() => void query.refetch()}
        serverPageNavigation={
          next || history.length > 0 ? (
            <CursorPageNavigation
              label="Block Storage message pages"
              resource="message"
              pageNumber={history.length + 1}
              canNext={canNext}
              onPrevious={() => setHistory((previous) => previous.slice(0, -1))}
              onNext={() => {
                if (next)
                  setHistory((previous) =>
                    previous.includes(next) ? previous : [...previous, next],
                  );
              }}
            />
          ) : null
        }
      />
      {cyclic ? (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not continue this message list.
        </p>
      ) : null}
      {(error || cyclic) && cursor ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setHistory([])}>
          <ChevronsLeft aria-hidden />
          Return to first page
        </Button>
      ) : null}
    </section>
  );
}
