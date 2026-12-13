"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { NotificationStateIcon } from "@/components/operations/NotificationStateIcon";
import { useOperations } from "@/components/operations/OperationsProvider";
import {
  notificationEntryHref,
  notificationHistoryHref,
  notificationOutcomeLabels,
} from "@/lib/notification-history";
import {
  operationMessageDetails,
  type OperationMessage,
} from "@/lib/operation-messages";
import { formatUtcTimestamp } from "@/lib/openstack/time";

const recentOperationLimit = 4;

function operationTime(message: OperationMessage) {
  return message.completedAt ?? message.acceptedAt;
}

export function recentOverviewOperations(
  messages: readonly OperationMessage[],
) {
  return messages
    .filter((message) => !message.dismissed)
    .sort((left, right) => {
      const progress =
        Number(right.state === "pending") - Number(left.state === "pending");
      return progress || operationTime(right) - operationTime(left);
    })
    .slice(0, recentOperationLimit);
}

export function RecentOperations() {
  const { messages } = useOperations();
  const recent = recentOverviewOperations(messages);

  return (
    <section
      aria-labelledby="recent-operations-heading"
      className="min-w-0 space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="recent-operations-heading" className="text-sm font-semibold">
          Recent operations
        </h2>
        <Link
          href={notificationHistoryHref}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          View notifications
          <ChevronRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
      {recent.length > 0 ? (
        <ul className="divide-y border-y">
          {recent.map((message) => {
            const details = operationMessageDetails(message);
            const dateTime = new Date(operationTime(message)).toISOString();
            return (
              <li key={message.key}>
                <Link
                  href={notificationEntryHref(message.key)}
                  prefetch={false}
                  className="group flex items-start gap-3 px-2 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <NotificationStateIcon
                    state={message.state}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium wrap-anywhere group-hover:underline">
                      {details.title}
                    </span>
                    <span className="mt-0.5 block text-sm text-muted-foreground wrap-anywhere">
                      {message.name}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span>{notificationOutcomeLabels[message.state]}</span>
                      <span>{details.serviceName}</span>
                      <time dateTime={dateTime}>
                        {formatUtcTimestamp(dateTime)}
                      </time>
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="flex min-h-14 items-center border-y px-2 py-3 text-sm text-muted-foreground">
          No recent operations in this session
        </p>
      )}
    </section>
  );
}
