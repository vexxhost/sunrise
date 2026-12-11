"use client";

import {
  Bell,
  CircleAlert,
  CircleCheck,
  Clock3,
  Info,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  operationMessageDetails,
  type OperationMessage,
} from "@/lib/operation-messages";
import { useOperations } from "./OperationsProvider";

const icons = {
  pending: { icon: Clock3, color: "text-muted-foreground" },
  succeeded: { icon: CircleCheck, color: "text-status-success" },
  "review-required": { icon: Info, color: "text-primary" },
  failed: { icon: CircleAlert, color: "text-status-danger" },
  unverified: { icon: TriangleAlert, color: "text-muted-foreground" },
};

function MessageEntry({
  message,
  onNavigate,
}: {
  message: OperationMessage;
  onNavigate: () => void;
}) {
  const { icon: Icon, color } = icons[message.state];
  const details = operationMessageDetails(message);
  return (
    <li className="flex items-start gap-2.5 px-3 py-3">
      <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${color}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{details.title}</p>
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
          <Link
            href={details.href}
            onClick={onNavigate}
            className="text-xs font-medium underline-offset-4 hover:underline"
          >
            {details.actionLabel}
          </Link>
        </div>
      </div>
      {message.requestId &&
      (message.state === "failed" || message.state === "unverified") ? (
        <CopyButton
          size="icon-xs"
          value={message.requestId}
          label="Copy request ID"
        />
      ) : null}
    </li>
  );
}

export function MessageCenter() {
  const { messages, markSeen } = useOperations();
  const [open, setOpen] = useState(false);
  const unread = messages.some((message) => message.unread);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) markSeen();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="Message center"
          aria-description={unread ? "New operation messages" : undefined}
          title="Message center"
          className="relative hover:bg-muted"
        >
          <Bell className="size-3.5" />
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
        collisionPadding={12}
        className="w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden p-0"
      >
        <h2 className="border-b px-3 py-2.5 text-sm font-semibold">
          Message center
        </h2>
        {messages.length ? (
          <ul className="max-h-[min(24rem,var(--radix-popover-content-available-height))] divide-y overflow-y-auto">
            {messages.map((message) => (
              <MessageEntry
                key={message.key}
                message={message}
                onNavigate={() => setOpen(false)}
              />
            ))}
          </ul>
        ) : (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            No operation messages
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
