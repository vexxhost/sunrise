"use client";

import { useId, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow, parseISO } from "date-fns";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import {
  serverActionsQueryOptions,
  serverActionQueryOptions,
} from "@/hooks/queries/useServers";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ServerAction } from "@/types/openstack";

interface ActionLogProps {
  serverId: string;
  regionId?: string;
  projectId?: string;
}

function formatTime(value: string | null | undefined) {
  if (!value) return "-";
  try {
    return `${value} (${formatDistanceToNow(parseISO(normalizeOpenStackTimestamp(value)), { addSuffix: true })})`;
  } catch {
    return value;
  }
}

function ActionEvents({
  serverId,
  regionId,
  projectId,
  requestId,
}: ActionLogProps & { requestId: string }) {
  const eventsQuery = useQuery(
    serverActionQueryOptions(regionId, projectId, serverId, requestId),
  );
  const events = eventsQuery.data?.events;
  const failed =
    eventsQuery.isError ||
    (eventsQuery.isPending && eventsQuery.errorUpdatedAt > 0);

  if (eventsQuery.isPending && !failed) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading events...
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {failed ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-destructive">
            {eventsQuery.data
              ? "Could not refresh events."
              : "Activity events unavailable."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={eventsQuery.isFetching}
            onClick={() => void eventsQuery.refetch()}
          >
            <RefreshCw />
            Retry events
          </Button>
        </div>
      ) : null}
      {eventsQuery.data && !events && !failed ? (
        <p className="text-sm text-muted-foreground">
          No event details returned for this action.
        </p>
      ) : events?.length === 0 && !failed ? (
        <p className="text-sm text-muted-foreground">No events recorded.</p>
      ) : events?.length ? (
        <Table aria-label="Action events">
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Started</TableHead>
              <TableHead>Finished</TableHead>
              <TableHead>Host</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event, index) => (
              <TableRow key={`${event.event}-${index}`}>
                <TableCell className="font-mono text-xs">
                  {event.event}
                </TableCell>
                <TableCell>{event.result ?? "-"}</TableCell>
                <TableCell>{formatTime(event.start_time)}</TableCell>
                <TableCell>{formatTime(event.finish_time)}</TableCell>
                <TableCell className="font-mono text-xs">
                  {event.host ?? event.hostId ?? "-"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}

function ActivityRow({
  action,
  ...scope
}: ActionLogProps & { action: ServerAction }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return (
    <>
      <TableRow>
        <TableCell className="w-10">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Events for ${action.action} (${action.request_id})`}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            title={expanded ? "Collapse events" : "Expand events"}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </Button>
        </TableCell>
        <TableCell className="font-medium">{action.action}</TableCell>
        <TableCell>
          <div className="flex items-center gap-1">
            <span
              className="max-w-40 truncate font-mono text-xs"
              title={action.request_id}
            >
              {action.request_id}
            </span>
            <CopyButton value={action.request_id} label="Copy request ID" />
          </div>
        </TableCell>
        <TableCell>{formatTime(action.start_time)}</TableCell>
        <TableCell className="font-mono text-xs">
          {action.user_id ?? "-"}
        </TableCell>
        <TableCell className="max-w-sm whitespace-normal [overflow-wrap:anywhere]">
          {action.message ?? "-"}
        </TableCell>
      </TableRow>
      {expanded ? (
        <TableRow id={detailsId}>
          <TableCell colSpan={6} className="bg-muted/30 whitespace-normal">
            <ActionEvents {...scope} requestId={action.request_id} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

export function ActionLog(scope: ActionLogProps) {
  const { serverId, regionId, projectId } = scope;
  const queryClient = useQueryClient();
  const activity = useQuery(
    serverActionsQueryOptions(regionId, projectId, serverId),
  );
  const eventKey = [regionId, projectId, "server-action", serverId];
  const fetchingEvents = useIsFetching({ queryKey: eventKey }) > 0;
  const actions = activity.data;
  const canRead = Boolean(regionId && projectId && serverId);
  const failed =
    activity.isError || (activity.isPending && activity.errorUpdatedAt > 0);

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Instance activity</h2>
        {canRead ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={activity.isFetching || fetchingEvents}
            onClick={() => {
              void activity.refetch();
              void queryClient.refetchQueries({
                queryKey: eventKey,
                type: "active",
              });
            }}
          >
            <RefreshCw />
            {failed ? "Retry activity" : "Refresh activity"}
          </Button>
        ) : null}
      </div>
      {failed || !canRead ? (
        <p role="status" className="text-sm text-destructive">
          {actions
            ? "Could not refresh activity."
            : "Instance activity unavailable."}
        </p>
      ) : activity.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading activity...
        </p>
      ) : null}
      {actions?.length === 0 && !failed ? (
        <p className="text-sm text-muted-foreground">
          No actions recorded for this instance.
        </p>
      ) : actions?.length ? (
        <Table aria-label="Activity history">
          <TableHeader>
            <TableRow>
              <TableHead>
                <span className="sr-only">Events</span>
              </TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Request ID</TableHead>
              <TableHead>Started</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {actions.map((action) => (
              <ActivityRow key={action.request_id} action={action} {...scope} />
            ))}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}
