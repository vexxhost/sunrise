"use client";

import { type FormEvent, useId, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow, parseISO } from "date-fns";
import { ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  serverActionsQueryOptions,
  serverActionQueryOptions,
} from "@/hooks/queries/useServers";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";
import { getNovaInstanceActivityRequest } from "@/lib/openstack/nova-activity-actions";
import {
  novaActivityHref,
  novaActivityRequestId,
  novaActivityRequestIdLength,
  novaActivityRequestParam,
} from "@/lib/openstack/nova-activity";
import {
  ResourceDetailFact,
  ResourceDetailId,
} from "@/components/resources/ResourceDetailSections";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ServerAction, ServerActionEvent } from "@/types/openstack";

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

function EventDetails({ events }: { events: ServerActionEvent[] | undefined }) {
  if (!events?.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {events
          ? "No events recorded."
          : "No event details returned for this action."}
      </p>
    );
  }
  return (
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
            <TableCell className="font-mono text-xs">{event.event}</TableCell>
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
  );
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
      {eventsQuery.data && (!failed || events?.length) ? (
        <EventDetails events={events} />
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
            {novaActivityRequestId.safeParse(action.request_id).success ? (
              <Link
                href={novaActivityHref(scope.serverId, action.request_id)}
                prefetch={false}
                className="max-w-40 truncate font-mono text-xs underline underline-offset-2"
                title={action.request_id}
              >
                {action.request_id}
              </Link>
            ) : (
              <span
                className="max-w-40 truncate font-mono text-xs"
                title={action.request_id}
              >
                {action.request_id}
              </span>
            )}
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

function ActivityHistory(scope: ActionLogProps) {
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

function ActivityRequest({
  serverId,
  projectId,
  regionId,
  requestId,
}: ActionLogProps & { requestId: string }) {
  const canRead = Boolean(projectId && regionId);
  const query = useQuery({
    queryKey: [regionId, projectId, "server-activity-request", serverId, requestId],
    queryFn: () => getNovaInstanceActivityRequest(
      { projectId: projectId!, regionId },
      serverId,
      requestId,
    ),
    enabled: canRead,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const result = query.isError ? undefined : query.data;
  const action = result?.ok ? result.data : undefined;
  const failure = result?.ok === false ? result.error : undefined;

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Activity request</h2>
        {canRead && failure?.retryable !== false ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
            {failure || query.isError ? "Retry request" : "Refresh request"}
          </Button>
        ) : null}
      </div>
      <dl className="grid gap-3 border-y py-3 sm:grid-cols-2">
        <ResourceDetailFact label="Request ID">
          <ResourceDetailId id={requestId} label="Copy request ID" />
        </ResourceDetailFact>
        {action ? (
          <>
            <ResourceDetailFact label="Action">{action.action}</ResourceDetailFact>
            <ResourceDetailFact label="Started">
              {formatTime(action.start_time)}
            </ResourceDetailFact>
            <ResourceDetailFact label="User">{action.user_id}</ResourceDetailFact>
            {action.message ? (
              <ResourceDetailFact label="Message">{action.message}</ResourceDetailFact>
            ) : null}
          </>
        ) : null}
      </dl>
      {action ? (
        <EventDetails events={action.events} />
      ) : failure || query.isError || !canRead ? (
        <p role="status" className="text-sm text-destructive wrap-anywhere">
          {failure?.message ?? "Instance activity request unavailable."}
        </p>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Loading activity request...
        </p>
      )}
    </section>
  );
}

export function ActionLog(scope: ActionLogProps) {
  const inputId = useId();
  const params = useSearchParams();
  const requests = params.getAll(novaActivityRequestParam);
  const selected = requests.length === 1
    ? novaActivityRequestId.safeParse(requests[0]).data
    : undefined;
  const [draft, setDraft] = useState<{ request: string | undefined; text: string }>();
  const inputValue = draft && draft.request === selected ? draft.text : (selected ?? "");
  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem(
      novaActivityRequestParam,
    );
    if (!(field instanceof HTMLInputElement)) return;
    const value = novaActivityRequestId.safeParse(field.value.trim());
    if (!value.success) {
      field.setCustomValidity("Enter a Nova request ID (req- followed by a UUID).");
      field.reportValidity();
      return;
    }
    if (value.data !== selected) {
      setDraft(undefined);
      window.history.pushState(null, "", novaActivityHref(scope.serverId, value.data));
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <form
          onSubmit={search}
          className="flex min-w-0 flex-wrap items-end gap-2"
        >
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={inputId}>Request ID</Label>
            <Input
              id={inputId}
              name={novaActivityRequestParam}
              type="search"
              autoComplete="off"
              required
              maxLength={novaActivityRequestIdLength}
              value={inputValue}
              className="w-72 max-w-full font-mono text-xs"
              onChange={(event) => {
                event.currentTarget.setCustomValidity("");
                setDraft({ request: selected, text: event.currentTarget.value });
              }}
            />
          </div>
          <Button type="submit" variant="outline">
            <Search /> Find request
          </Button>
        </form>
        {requests.length ? (
          <Link
            href={novaActivityHref(scope.serverId)}
            prefetch={false}
            scroll={false}
            className={buttonVariants({ variant: "ghost" })}
          >
            All activity
          </Link>
        ) : null}
      </div>
      {selected ? (
        <ActivityRequest key={selected} {...scope} requestId={selected} />
      ) : requests.length ? (
        <p role="status" className="text-sm text-destructive">
          Invalid Nova request ID.
        </p>
      ) : (
        <ActivityHistory {...scope} />
      )}
    </div>
  );
}
