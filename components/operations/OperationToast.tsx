"use client";

import Link from "next/link";
import { ArrowRight, CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  operationMessageDetails,
  type OperationMessage,
} from "@/lib/operation-messages";
import { cn } from "@/lib/utils";

const appearances = {
  succeeded: {
    tone: "success",
    Icon: CircleCheck,
    surface: "border-status-success-border bg-status-success-soft",
    accent: "text-status-success",
  },
  failed: {
    tone: "danger",
    Icon: CircleAlert,
    surface: "border-status-danger-border bg-status-danger-soft",
    accent: "text-status-danger",
  },
  "review-required": {
    tone: "info",
    Icon: Info,
    surface: "border-border bg-popover",
    accent: "text-primary",
  },
  unverified: {
    tone: "default",
    Icon: TriangleAlert,
    surface: "border-border bg-popover",
    accent: "text-muted-foreground",
  },
} as const;

export function OperationToast({
  message,
  onDismiss,
}: {
  message: OperationMessage;
  onDismiss: () => void;
}) {
  if (message.state === "pending") return null;
  const { tone, Icon, surface, accent } = appearances[message.state];
  const details = operationMessageDetails(message);

  return (
    <div
      data-operation-toast={tone}
      className={cn(
        "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 rounded-md border p-3 text-popover-foreground shadow-md",
        surface,
      )}
    >
      <Icon aria-hidden="true" className={cn("mt-0.5 size-4", accent)} />
      <div className="min-w-0 space-y-1.5">
        <p className="text-sm font-semibold [overflow-wrap:anywhere]">{details.title}</p>
        <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <p className="line-clamp-2">{message.name}</p>
          {details.reason ? <p>{details.reason}</p> : null}
        </div>
        <Link
          href={details.href}
          prefetch={false}
          onNavigate={onDismiss}
          className={cn(
            "inline-flex min-h-6 max-w-full items-center gap-1 rounded-xs text-xs font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current",
            accent,
          )}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{details.actionLabel}</span>
          <ArrowRight aria-hidden="true" className="size-3 shrink-0" />
        </Link>
      </div>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss notification"
        title="Dismiss notification"
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
