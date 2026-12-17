"use client";

import { ArrowLeft, ArrowRight, Bell, Search, Settings2, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { ProjectContextHeader } from "@/components/overview/ProjectContextHeader";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  filterNotificationHistory,
  notificationEntryHref,
  notificationEntryParam,
  notificationHistoryHref,
  notificationHistoryRows,
  notificationOutcomeLabels,
  type NotificationHistoryRow,
} from "@/lib/notification-history";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { isCinderDeletionBatch } from "@/lib/openstack/cinder-operation-diagnostics";
import { operationScopeKey } from "@/lib/operation-messages";
import { cn } from "@/lib/utils";
import { NotificationStateIcon } from "./NotificationStateIcon";
import { CinderDeletionTargets } from "./CinderDeletionTargets";
import { NotificationPreferencesDialog } from "./NotificationPreferencesDialog";
import { useOperations } from "./OperationsProvider";

const initialFilters = { query: "", service: "", outcome: "", includeDismissed: false };

function selectEntry(key?: string) {
  window.history.replaceState(null, "", key ? notificationEntryHref(key) : notificationHistoryHref);
}

function NotificationTime({ timestamp, dateOnly = false }: { timestamp: number; dateOnly?: boolean }) {
  const iso = new Date(timestamp).toISOString();
  const exact = formatUtcTimestamp(iso);
  return <time dateTime={iso} title={exact}>{dateOnly ? iso.slice(0, 10) : exact}</time>;
}

function NotificationField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-b py-3 last:border-b-0 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function NotificationDetails({
  row,
  headingRef,
  onBack,
  onDismiss,
}: {
  row: NotificationHistoryRow;
  headingRef: Ref<HTMLHeadingElement>;
  onBack: () => void;
  onDismiss: () => void;
}) {
  const { message, details } = row;
  const actions = details.diagnostic ? [details.diagnostic, details] : [details];
  return (
    <section id="notification-detail" aria-labelledby="notification-detail-heading" className="min-w-0 lg:pl-6">
      <Button type="button" variant="ghost" size="sm" className="-ml-2 mb-4 lg:hidden" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        Back to notifications
      </Button>
      <div className="space-y-2 border-b pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            ref={headingRef}
            id="notification-detail-heading"
            tabIndex={-1}
            className="min-w-0 scroll-mt-24 text-xl font-semibold [overflow-wrap:anywhere] focus:outline-none"
          >
            {details.title}
          </h2>
          {message.dismissed ? <Badge variant="outline">Dismissed</Badge> : null}
          {details.deletedResource ? <Badge variant="outline">{details.deletedResource.label}</Badge> : null}
        </div>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{message.name}</p>
        {details.reason ? <p className="text-sm [overflow-wrap:anywhere]">{details.reason}</p> : null}
      </div>
      <dl className="border-b text-sm">
        <NotificationField label="Service">{details.serviceName}</NotificationField>
        <NotificationField label="Outcome">
          <span className="flex items-center gap-2">
            <NotificationStateIcon state={message.state} />
            {notificationOutcomeLabels[message.state]}
          </span>
        </NotificationField>
        <NotificationField label="Started at"><NotificationTime timestamp={message.acceptedAt} /></NotificationField>
        {message.state !== "pending" && message.completedAt !== undefined ? (
          <NotificationField label="Recorded at"><NotificationTime timestamp={message.completedAt} /></NotificationField>
        ) : null}
        {message.requestId ? (
          <NotificationField label="Request ID">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{message.requestId}</span>
              <CopyButton size="icon-xs" value={message.requestId} label="Copy request ID" />
            </div>
          </NotificationField>
        ) : null}
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {actions.map(({ href, actionLabel }) => (
          <Link key={href} prefetch={false} href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {actionLabel}
            <ArrowRight aria-hidden="true" />
          </Link>
        ))}
        {message.state !== "pending" && !message.dismissed ? (
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
            <X aria-hidden="true" />
            Dismiss notification
          </Button>
        ) : null}
      </div>
      {isCinderDeletionBatch(message) && (
        <div className="mt-4">
          <CinderDeletionTargets message={message} />
        </div>
      )}
    </section>
  );
}

function ScopedHistory() {
  const { messages, dismissCompleted, markSeen } = useOperations();
  const [filters, setFilters] = useState(initialFilters);
  const selectedKey = useSearchParams().get(notificationEntryParam);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const itemButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusOnReturn = useRef<string | null>(null);
  const rows = useMemo(() => notificationHistoryRows(messages), [messages]);
  const services = useMemo(
    () => [...new Set(rows.map(({ details }) => details.serviceName))].sort(),
    [rows],
  );
  const visible = filterNotificationHistory(rows, filters);
  const selected = rows.find(({ message }) => message.key === selectedKey && (filters.includeDismissed || !message.dismissed));
  const activeKey = selected?.message.key;
  const filtered = Boolean(filters.query || filters.service || filters.outcome || filters.includeDismissed);

  useEffect(() => { markSeen(); }, [markSeen]);
  useEffect(() => {
    if (activeKey) {
      heading.current?.focus();
    } else if (focusOnReturn.current !== null) {
      (itemButtons.current.get(focusOnReturn.current) ?? search.current)?.focus();
      focusOnReturn.current = null;
    }
  }, [activeKey]);

  function changeFilters(patch: Partial<typeof initialFilters>) {
    if (selectedKey) selectEntry();
    setFilters((current) => ({ ...current, ...patch }));
  }

  function dismiss(key: string) {
    if (activeKey === key && filters.includeDismissed) {
      heading.current?.focus();
    } else if (activeKey === key) {
      focusOnReturn.current = "";
      selectEntry();
    } else {
      search.current?.focus();
    }
    dismissCompleted(key);
  }

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)]">
      <section aria-label="Notification list" className={cn("min-w-0 lg:block lg:border-r lg:pr-6", selected && "hidden")}>
        <div className="space-y-3 pb-3">
          <div className="space-y-1.5">
            <Label htmlFor="notification-search">Search notifications</Label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
              <Input
                ref={search}
                id="notification-search"
                type="search"
                value={filters.query}
                onChange={(event) => changeFilters({ query: event.target.value })}
                className="pl-9"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="notification-service">Service</Label>
              <Select value={filters.service || "all"} onValueChange={(value) => changeFilters({ service: value === "all" ? "" : value })}>
                <SelectTrigger id="notification-service" className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All services</SelectItem>
                  {services.map((service) => <SelectItem key={service} value={service}>{service}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="notification-outcome">Outcome</Label>
              <Select value={filters.outcome || "all"} onValueChange={(value) => changeFilters({ outcome: value === "all" ? "" : value })}>
                <SelectTrigger id="notification-outcome" className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All outcomes</SelectItem>
                  {Object.entries(notificationOutcomeLabels).map(([outcome, label]) => (
                    <SelectItem key={outcome} value={outcome}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex items-center gap-2">
              <Checkbox
                id="notification-dismissed"
                checked={filters.includeDismissed}
                onCheckedChange={(checked) => changeFilters({ includeDismissed: checked === true })}
              />
              <Label htmlFor="notification-dismissed">Include dismissed</Label>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!filtered}
              onClick={() => {
                changeFilters(initialFilters);
                search.current?.focus();
              }}
            >
              Clear filters
            </Button>
          </div>
        </div>
        <p role="status" className="border-y py-2 text-xs text-muted-foreground">
          {visible.length} {visible.length === 1 ? "notification" : "notifications"}
        </p>
        {visible.length ? (
          <ul className="divide-y border-b">
            {visible.map(({ message, details }) => {
              const isSelected = activeKey === message.key;
              return (
                <li key={message.key} className={cn("flex items-start gap-1", isSelected && "bg-accent/70")}>
                  <button
                    ref={(node) => {
                      if (node) itemButtons.current.set(message.key, node);
                      else itemButtons.current.delete(message.key);
                    }}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (isSelected) heading.current?.focus();
                      else selectEntry(message.key);
                    }}
                    className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 px-2 py-3 text-left hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <NotificationStateIcon state={message.state} className="mt-0.5" />
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">{details.title}</span>
                    <span
                      title={message.name}
                      className="col-start-2 line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {message.name}
                    </span>
                    <span className="col-start-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{details.serviceName}</span>
                      <NotificationTime timestamp={message.completedAt ?? message.acceptedAt} dateOnly />
                      {message.dismissed ? <Badge variant="outline">Dismissed</Badge> : null}
                      {details.deletedResource ? <Badge variant="outline">{details.deletedResource.label}</Badge> : null}
                    </span>
                  </button>
                  {message.state !== "pending" && !message.dismissed ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Dismiss ${details.title}: ${message.name}`}
                      title="Dismiss notification"
                      className="mt-2 mr-1"
                      onClick={() => dismiss(message.key)}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="border-b px-2 py-8 text-center text-sm text-muted-foreground">
            {filtered ? "No matching notifications" : "No notifications"}
          </p>
        )}
      </section>
      {selected ? (
        <NotificationDetails
          row={selected}
          headingRef={heading}
          onBack={() => {
            focusOnReturn.current = selected.message.key;
            selectEntry();
          }}
          onDismiss={() => dismiss(selected.message.key)}
        />
      ) : (
        <div className="hidden min-h-56 items-center justify-center gap-2 text-sm text-muted-foreground lg:flex">
          <Bell aria-hidden="true" className="size-4" />
          No notification selected
        </div>
      )}
    </div>
  );
}

export function NotificationHistory() {
  const context = useCloudContext();
  const { canSaveMute, muteChangePending } = useOperations();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const preferencesControl = useRef<HTMLButtonElement>(null);
  const { project, region } = context;
  const scopeKey = project.id && region.id ? operationScopeKey({ projectId: project.id, regionId: region.id }) : "no-scope";

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-5 px-4 py-6 sm:px-6 lg:px-8">
      <Breadcrumbs />
      <ProjectContextHeader
        title="Notifications"
        context={context}
        actions={(
          <Button
            ref={preferencesControl}
            type="button"
            variant="outline"
            disabled={!canSaveMute || muteChangePending}
            onClick={() => setPreferencesOpen(true)}
          >
            <Settings2 aria-hidden="true" />
            Notification preferences
          </Button>
        )}
      />
      <NotificationPreferencesDialog
        open={preferencesOpen}
        onOpenChange={setPreferencesOpen}
        onRestoreFocus={() => preferencesControl.current?.focus()}
      />
      <Suspense>
        <ScopedHistory key={scopeKey} />
      </Suspense>
    </div>
  );
}
