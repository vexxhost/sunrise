"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { MutationSubmissionIssue } from "@/lib/openstack/mutation-submission";

export function MutationSubmissionSummary({ count, total, pending, resourceLabel = "requests", resultLabel = "accepted" }: {
  count: number;
  total: number;
  pending: boolean;
  resourceLabel?: string;
  resultLabel?: "accepted" | "deleted";
}) {
  const summaryRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!pending) summaryRef.current?.focus();
  }, [count, pending]);

  return (
    <span ref={summaryRef} tabIndex={-1}>
      {count === 0 ? `No ${resourceLabel} were confirmed as ${resultLabel}.`
        : `${count} of ${total} ${resourceLabel} ${resultLabel}.`}
    </span>
  );
}

type SubmissionResource = { id: string; name?: string | null };

export function MutationSubmissionIssues({ resources, issues, unconfirmedMessage, renderUnconfirmedAction, label = "Unresolved requests", showIds = false }: {
  resources: SubmissionResource[];
  issues: ReadonlyMap<string, MutationSubmissionIssue>;
  unconfirmedMessage: string;
  renderUnconfirmedAction?: (resource: SubmissionResource) => ReactNode;
  label?: string;
  showIds?: boolean;
}) {
  return (
    <ul
      aria-label={label}
      tabIndex={0}
      className="max-h-[min(9rem,25dvh)] divide-y overflow-y-auto rounded-md border px-3 text-sm wrap-anywhere"
    >
      {resources.map(({ id, name }) => {
        const issue = issues.get(id);
        if (!issue) return null;
        return (
          <li key={id} className="space-y-1 py-2">
            <p className="font-medium">{name || id}</p>
            {showIds && <p className="font-mono text-xs text-muted-foreground">{id}</p>}
            <p className="text-muted-foreground">
              {issue.state === "unconfirmed"
                ? `Unconfirmed. ${unconfirmedMessage}`
                : `Rejected${issue.retryable ? " (retry available)" : ""}. ${issue.message}`}
            </p>
            {issue.state === "unconfirmed" && renderUnconfirmedAction?.({ id, name })}
          </li>
        );
      })}
    </ul>
  );
}
