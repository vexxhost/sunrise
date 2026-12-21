"use client";

import { useEffect, useRef } from "react";
import type { CinderDeletionIssue } from "@/lib/openstack/cinder-deletion-submission";

export function CinderDeletionSummary({ accepted, total, pending }: {
  accepted: number;
  total: number;
  pending: boolean;
}) {
  const summaryRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!pending) summaryRef.current?.focus();
  }, [accepted, pending]);

  return (
    <span ref={summaryRef} tabIndex={-1}>
      {accepted === 0 ? "No deletion requests were confirmed as accepted."
        : `${accepted} of ${total} deletion requests accepted.`}
    </span>
  );
}

export function CinderDeletionIssues({ kind, resources, issues, showIds = false }: {
  kind: "volume" | "snapshot" | "backup";
  resources: { id: string; name?: string | null }[];
  issues: ReadonlyMap<string, CinderDeletionIssue>;
  showIds?: boolean;
}) {
  return (
    <ul
      aria-label="Unresolved deletion requests"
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
                ? `Unconfirmed. Check this ${kind}'s status before trying again.`
                : `Rejected${issue.retryable ? " (retry available)" : ""}. ${issue.message}`}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
