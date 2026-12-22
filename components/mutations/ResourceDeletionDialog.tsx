"use client";

import { useRef, useState, useTransition } from "react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { MutationSubmissionIssues, MutationSubmissionSummary } from "@/components/mutations/MutationSubmissionResults";
import type { MutationResult, MutationScope } from "@/lib/mutations";
import {
  classifyMutationSubmission,
  mergeMutationSubmissionBatch,
  mutationSubmissionTargets,
  type MutationSubmissionBatch,
  type MutationSubmissionIssue,
} from "@/lib/openstack/mutation-submission";

type Props = {
  resources: { id: string; name: string }[];
  scope: { projectId?: string; regionId?: string };
  remove: (scope: MutationScope, id: string) => Promise<MutationResult<null>>;
  onComplete: (confirmedIds: string[]) => Promise<void> | void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  title: string;
  description: string;
  confirmLabel: string;
  unconfirmedMessage: string;
  completion?: { resourceLabel: string; resultLabel: "deleted" };
  showIds?: boolean;
  concurrency?: 1 | 4;
};

export function ResourceDeletionDialog({
  resources, scope, remove, onComplete, onClose, onCloseAutoFocus,
  title, description, confirmLabel, unconfirmedMessage, completion, showIds,
  concurrency = 1,
}: Props) {
  const [outcome, setOutcome] = useState<MutationSubmissionBatch | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const targets = mutationSubmissionTargets(resources, outcome);
  const { projectId, regionId } = scope;

  function confirm() {
    if (inFlight.current || pending || !targets.length || !projectId || !regionId) return;
    const expected = { projectId, regionId };
    inFlight.current = true;
    startTransition(async () => {
      try {
        const issues = new Map<string, MutationSubmissionIssue>();
        const confirmedIds: string[] = [];
        for (let offset = 0; offset < targets.length; offset += concurrency) {
          const batch = targets.slice(offset, offset + concurrency);
          const submissions = await Promise.allSettled(batch.map(async ({ id }) => remove(expected, id)));
          for (const [index, response] of submissions.entries()) {
            const { id } = batch[index];
            const result = classifyMutationSubmission(response, expected);
            if (result.state === "accepted") confirmedIds.push(id);
            else issues.set(id, result);
          }
        }

        const next = mergeMutationSubmissionBatch(outcome, targets, confirmedIds.length, issues);
        const refresh = confirmedIds.length
          ? Promise.resolve().then(() => onComplete(confirmedIds)).catch(() => undefined)
          : undefined;
        if (next.issues.size) {
          setOutcome(next);
          return;
        }
        await refresh;
        startTransition(onClose);
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <MutationConfirmationDialog
      open
      title={outcome ? "Deletion results" : title}
      description={outcome ? (
        <MutationSubmissionSummary count={outcome.confirmed} total={resources.length} pending={pending}
          resourceLabel="deletion requests" {...completion} />
      ) : description}
      confirmLabel={outcome ? `Retry ${targets.length} ${targets.length === 1 ? "request" : "requests"}` : confirmLabel}
      cancelLabel={outcome ? "Close" : "Cancel"}
      pendingLabel="Deleting"
      pending={pending}
      confirmDisabled={!targets.length || !projectId || !regionId}
      hideConfirm={Boolean(outcome && !targets.length)}
      error={!projectId || !regionId ? "Select a project and region before deleting resources." : null}
      variant="destructive"
      onConfirm={confirm}
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => !open && !inFlight.current && onClose()}
    >
      {outcome ? (
        <MutationSubmissionIssues resources={resources} issues={outcome.issues}
          label="Unresolved deletion requests" unconfirmedMessage={unconfirmedMessage} showIds={showIds} />
      ) : (
        <ul aria-label="Selected resources"
          className="max-h-[min(9rem,25dvh)] divide-y overflow-y-auto rounded-md border px-3 text-sm wrap-anywhere">
          {resources.map(({ id, name }) => (
            <li key={id} className="space-y-1 py-2">
              <p>{name}</p>
              {showIds && <p className="font-mono text-xs text-muted-foreground">{id}</p>}
            </li>
          ))}
        </ul>
      )}
    </MutationConfirmationDialog>
  );
}
