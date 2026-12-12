"use client";

import {
  ArrowRight,
  Bell,
  BellOff,
  Settings2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  notificationHistoryHref, notificationHistoryRows, notificationPreviewLimit, type NotificationHistoryRow,
} from "@/lib/notification-history";
import { formatAge, formatUtcTimestamp } from "@/lib/openstack/time";
import { NotificationStateIcon } from "./NotificationStateIcon";
import { NotificationPreferencesDialog } from "./NotificationPreferencesDialog";
import { useOperations } from "./OperationsProvider";

function MessageEntry({
  row,
  now,
  onNavigate,
  onDismiss,
}: {
  row: NotificationHistoryRow;
  now: number;
  onNavigate: () => void;
  onDismiss?: () => void;
}) {
  const { message, details } = row;
  const timestamp = message.completedAt ?? message.acceptedAt;
  const dateTime = new Date(timestamp).toISOString();
  const exactTime = formatUtcTimestamp(dateTime);
  const relativeTime = now - timestamp < 60_000
    ? "Just now"
    : `${formatAge(dateTime, now)} ago`;
  return (
    <li className="flex items-start gap-2.5 px-3 py-3">
      <NotificationStateIcon state={message.state} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{details.title}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {message.name}
        </p>
        {details.reason ? (
          <p className="text-xs text-muted-foreground">{details.reason}</p>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs text-muted-foreground">
            {details.serviceName}
          </span>
          <time
            dateTime={dateTime}
            title={exactTime}
            aria-label={`${relativeTime}, ${exactTime}`}
            className="text-xs text-muted-foreground"
          >
            {relativeTime}
          </time>
          {details.resourceDeleted ? <span className="text-xs text-muted-foreground">Resource deleted</span> : null}
          <Link
            href={details.href}
            prefetch={false}
            onNavigate={onNavigate}
            className="text-xs font-medium underline-offset-4 hover:underline"
          >
            {details.actionLabel}
          </Link>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {message.requestId &&
        (message.state === "failed" || message.state === "unverified") ? (
          <CopyButton
            size="icon-xs"
            value={message.requestId}
            label="Copy request ID"
          />
        ) : null}
        {onDismiss ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`Dismiss ${details.title}: ${message.name}`}
            title="Dismiss notification"
            onClick={onDismiss}
          >
            <X aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function MessageCenter() {
  const {
    messages, markSeen, dismissCompleted, notificationsMuted, changeMute,
    canSaveMute, muteChangePending, muteError,
  } = useOperations();
  const [open, setOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [now, setNow] = useState(0);
  const muteControl = useRef<HTMLButtonElement>(null);
  const bellControl = useRef<HTMLButtonElement>(null);
  const unread = messages.some((message) => message.unread);
  const rows = notificationHistoryRows(messages);
  const running = rows.filter(({ message }) => message.state === "pending");
  const previous = rows.filter(({ message }) => message.state !== "pending" && !message.dismissed);
  const BellIcon = notificationsMuted ? BellOff : Bell;

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);

  const dismiss = (key?: string) => {
    muteControl.current?.focus();
    dismissCompleted(key);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setNow(Date.now());
          markSeen();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={bellControl}
          variant="outline"
          size="icon"
          aria-label="Message center"
          aria-description={unread ? "New operation messages" : undefined}
          title={notificationsMuted ? "Message center (notifications muted)" : "Message center"}
          className="relative hover:bg-muted"
        >
          <BellIcon aria-hidden="true" className="size-3.5" />
          {unread ? (
            <span
              className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
              aria-hidden="true"
            />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Message center"
        onCloseAutoFocus={(event) => {
          if (preferencesOpen) event.preventDefault();
        }}
        collisionPadding={12}
        className="flex max-h-[min(28rem,var(--radix-popover-content-available-height))] w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
      >
        <header className="shrink-0 border-b px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <h2 className="py-1 text-sm font-semibold">Tasks and notifications</h2>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!previous.length}
              onClick={() => dismiss()}
            >
              Dismiss all
            </Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <Button
              ref={muteControl}
              type="button"
              role="switch"
              aria-checked={notificationsMuted}
              aria-disabled={!canSaveMute || muteChangePending}
              variant="ghost"
              size="sm"
              className="-ml-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => changeMute(!notificationsMuted)}
            >
              <span
                aria-hidden="true"
                className="flex h-4 w-7 shrink-0 items-center rounded-full border border-border bg-muted-foreground/35 p-0.5 in-[[aria-checked=true]]:border-primary in-[[aria-checked=true]]:bg-primary"
              >
                <span className="size-2.5 rounded-full bg-background motion-safe:transition-transform in-[[aria-checked=true]]:translate-x-3 in-[[aria-checked=true]]:bg-primary-foreground" />
              </span>
              Mute notifications
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Notification preferences"
              title="Notification preferences"
              disabled={!canSaveMute || muteChangePending}
              onClick={() => {
                setPreferencesOpen(true);
                setOpen(false);
              }}
            >
              <Settings2 aria-hidden="true" />
            </Button>
          </div>
          {muteError ? (
            <p role="alert" className="px-1 text-xs text-status-danger">
              Could not save notification preference.
            </p>
          ) : null}
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {running.length ? (
            <section aria-label="In progress">
              <h3 className="border-b bg-muted/40 px-3 py-2 text-xs font-semibold">
                In progress{running.length > notificationPreviewLimit ? ` (${running.length})` : null}
              </h3>
              <ul className="divide-y">
                {running.slice(0, notificationPreviewLimit).map((row) => (
                  <MessageEntry key={row.message.key} row={row} now={now} onNavigate={() => setOpen(false)} />
                ))}
              </ul>
            </section>
          ) : null}
          {previous.length ? (
            <section aria-label="Previous">
              <h3 className="border-y bg-muted/40 px-3 py-2 text-xs font-semibold">
                Previous{previous.length > notificationPreviewLimit ? ` (${previous.length})` : null}
              </h3>
              <ul className="divide-y">
                {previous.slice(0, notificationPreviewLimit).map((row) => (
                  <MessageEntry
                    key={row.message.key}
                    row={row}
                    now={now}
                    onNavigate={() => setOpen(false)}
                    onDismiss={() => dismiss(row.message.key)}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {!running.length && !previous.length ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              No operation messages
            </p>
          ) : null}
        </div>
        <footer className="shrink-0 border-t p-1.5">
          <Link
            href={notificationHistoryHref}
            className={buttonVariants({ variant: "ghost", size: "sm", className: "w-full justify-between" })}
            onNavigate={() => setOpen(false)}
          >
            View all
            <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </footer>
      </PopoverContent>
      <NotificationPreferencesDialog
        open={preferencesOpen}
        onOpenChange={setPreferencesOpen}
        onRestoreFocus={() => bellControl.current?.focus()}
      />
    </Popover>
  );
}
