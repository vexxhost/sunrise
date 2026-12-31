"use client";

import { type FormEvent, useId, useState } from "react";
import {
  queryOptions,
  useIsFetching,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { formatDistanceToNow, parseISO } from "date-fns";
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  RefreshCw,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useInventoryPageHistory } from "@/hooks/useInventoryPageHistory";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";
import {
  getNovaInstanceActivityRequest,
  listNovaInstanceActivityPage,
} from "@/lib/openstack/nova-activity-actions";
import {
  novaActivityHref,
  novaActivityKeys,
  novaActivityRequestId,
  novaActivityRequestIdLength,
  novaActivityRequestParam,
} from "@/lib/openstack/nova-activity";
import type { InstanceLinkScope } from "@/lib/openstack/nova-instance-navigation";
import {
  ResourceDetailFact,
  ResourceDetailId,
} from "@/components/resources/ResourceDetailSections";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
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
  linkScope?: InstanceLinkScope;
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
          <TableHead>Host ID</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {events.map((event, index) => (
          <TableRow key={`${event.event}-${index}`}>
            <TableCell className="font-mono text-xs">{event.event}</TableCell>
            <TableCell>{event.result ?? "-"}</TableCell>
            <TableCell>{formatTime(event.start_time)}</TableCell>
            <TableCell>{formatTime(event.finish_time)}</TableCell>
            <TableCell className="font-mono text-xs">{event.hostId ?? "-"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function activityRequestQuery(
  { regionId, projectId, serverId }: ActionLogProps,
  requestId: string,
) {
  return queryOptions({
    queryKey: novaActivityKeys(regionId, projectId, serverId).request(requestId),
    queryFn: () => getNovaInstanceActivityRequest(
      { projectId: projectId!, regionId }, serverId, requestId,
    ),
    enabled: Boolean(projectId && regionId),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

function ActionEvents({
  serverId,
  regionId,
  projectId,
  requestId,
}: ActionLogProps & { requestId: string }) {
  const eventsQuery = useQuery(
    activityRequestQuery({ regionId, projectId, serverId }, requestId),
  );
  const action = !eventsQuery.isError && eventsQuery.data?.ok ? eventsQuery.data.data : null;
  const failure = eventsQuery.data?.ok === false ? eventsQuery.data.error : null;
  const failed =
    eventsQuery.isError || Boolean(failure) ||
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
            {failure?.message ?? "Activity events unavailable."}
          </p>
          {failure?.retryable !== false ? (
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
          ) : null}
        </div>
      ) : null}
      {action ? <EventDetails events={action.events} /> : null}
    </div>
  );
}

function ActivityRow({
  action,
  ...scope
}: ActionLogProps & { action: ServerAction }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const supportedId = novaActivityRequestId.safeParse(action.request_id).success;
  return (
    <>
      <TableRow>
        <TableCell className="w-10">
          {supportedId ? (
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
          ) : null}
        </TableCell>
        <TableCell className="font-medium">{action.action}</TableCell>
        <TableCell>
          <div className="flex items-center gap-1">
            {supportedId ? (
              <Link
                href={novaActivityHref(scope.serverId, action.request_id, scope.linkScope)}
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
  const canRead = Boolean(regionId && projectId && serverId);
  const [history, setHistory] = useInventoryPageHistory(
    canRead
      ? JSON.stringify(["nova-activity", regionId, projectId, serverId])
      : null,
  );
  const cursor = history.at(-1) ?? null;
  const keys = novaActivityKeys(regionId, projectId, serverId);
  const activity = useQuery({
    queryKey: keys.page(cursor),
    queryFn: () => listNovaInstanceActivityPage(
      { projectId: projectId!, regionId }, serverId, cursor,
    ),
    enabled: canRead,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const eventKey = keys.requests;
  const fetchingEvents = useIsFetching({ queryKey: eventKey }) > 0;
  const page = !activity.isError && activity.data?.ok ? activity.data.data : null;
  const failure = activity.data?.ok === false ? activity.data.error : null;
  const failed =
    activity.isError || Boolean(failure) || (activity.isPending && activity.errorUpdatedAt > 0);
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Instance activity</h2>
        {canRead && failure?.retryable !== false ? (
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
          {failure?.message ?? "Instance activity unavailable."}
        </p>
      ) : activity.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading activity...
        </p>
      ) : null}
      {page?.actions.length === 0 && !failed ? (
        <p className="text-sm text-muted-foreground">
          {cursor
            ? "No more activity for this instance."
            : "No actions recorded for this instance."}
        </p>
      ) : page?.actions.length ? (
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
            {page.actions.map((action) => (
              <ActivityRow key={action.request_id} action={action} {...scope} />
            ))}
          </TableBody>
        </Table>
      ) : null}
      {next || history.length ? (
        <CursorPageNavigation
          label="Instance activity pages"
          resource="activity"
          pageNumber={history.length + 1}
          canNext={Boolean(next && !cyclic && !activity.isFetching)}
          onPrevious={() => setHistory((previous) => previous.slice(0, -1))}
          onNext={() => {
            if (next) {
              setHistory((previous) => previous.includes(next) ? previous : [...previous, next]);
            }
          }}
        />
      ) : null}
      {cyclic ? (
        <p role="alert" className="text-sm text-destructive">
          Could not continue this activity history.
        </p>
      ) : null}
      {cursor && (failed || cyclic) ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setHistory([])}>
          <ChevronsLeft /> Return to first page
        </Button>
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
  const query = useQuery(
    activityRequestQuery({ regionId, projectId, serverId }, requestId),
  );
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
      window.history.pushState(null, "", novaActivityHref(scope.serverId, value.data, scope.linkScope));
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
            href={novaActivityHref(scope.serverId, undefined, scope.linkScope)}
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
