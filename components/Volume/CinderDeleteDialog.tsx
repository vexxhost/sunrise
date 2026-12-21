"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { deleteSnapshotAction, deleteVolumeAction } from "@/lib/openstack/cinder-actions";
import {
  classifyCinderDeletionSubmission,
  type CinderDeletionIssue,
} from "@/lib/openstack/cinder-deletion-submission";
import {
  MAX_CINDER_DELETE_BATCH_SIZE, volumeDeleteBatchTargets, volumeDeleteReceipt,
  volumeSnapshotDeleteBatchTargets, volumeSnapshotDeleteReceipt,
} from "@/lib/openstack/cinder-deletion-receipts";

interface CinderDeleteDialogProps {
  kind: "volume" | "snapshot";
  resources: { id: string; name?: string | null; sourceId?: string }[];
  onComplete: () => Promise<void> | void;
  onCloseAutoFocus: (event: Event, deletionAccepted: boolean) => void;
  onDeleteSuccess?: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  regionId?: string;
}

export function CinderDeleteDialog({
  kind,
  resources,
  onComplete,
  onCloseAutoFocus,
  onDeleteSuccess,
  onOpenChange,
  projectId,
  regionId,
}: CinderDeleteDialogProps) {
  const { registerOperation } = useOperations();
  const deletionAccepted = useRef(false);
  const inFlight = useRef(false);
  const summaryRef = useRef<HTMLSpanElement>(null);
  const [outcome, setOutcome] = useState<{
    accepted: number;
    issues: Map<string, CinderDeletionIssue>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const targets = outcome ? resources.filter(({ id }) => {
    const issue = outcome.issues.get(id);
    return issue?.state === "rejected" && issue.retryable;
  }) : resources;
  const limitExceeded = targets.length > MAX_CINDER_DELETE_BATCH_SIZE;
  const snapshot = kind === "snapshot";
  const batch = resources.length > 1;

  useEffect(() => {
    if (outcome && !pending) summaryRef.current?.focus();
  }, [outcome, pending]);

  const confirm = () => {
    if (inFlight.current || pending || limitExceeded || !targets.length) return;
    if (!projectId || !regionId) {
      setError(`Select a project and region before deleting ${kind}s.`);
      return;
    }
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      const scope = { projectId, regionId };
      const remove = snapshot ? deleteSnapshotAction : deleteVolumeAction;
      try {
        const results = await Promise.allSettled(targets.map(async ({ id }) => remove(scope, id)));
        const issues = new Map(outcome?.issues);
        const receipts: { id: string; sourceId?: string; requestId?: string }[] = [];
        let accepted = 0;
        for (const [index, result] of results.entries()) {
          const { id, name, sourceId } = targets[index];
          const submission = classifyCinderDeletionSubmission(result, scope);
          if (submission.state !== "accepted") {
            issues.set(id, submission);
            continue;
          }
          accepted++;
          issues.delete(id);
          deletionAccepted.current = true;
          const label = name || id;
          const requestId = volumeDeleteReceipt.shape.requestId.safeParse(submission.requestId).data;
          if (batch) {
            const schema = snapshot ? volumeSnapshotDeleteReceipt : volumeDeleteReceipt;
            const receipt = schema.safeParse({ id, sourceId, requestId });
            if (receipt.success) receipts.push(receipt.data);
          } else if (!snapshot) {
            registerOperation({ kind: "volume-delete", resourceId: id, name: label, scope, requestId });
          } else if (sourceId) {
            registerOperation({ kind: "volume-snapshot-delete", resourceId: id, sourceId, name: label, scope, requestId });
          }
        }

        if (receipts.length) {
          const details = {
            resourceId: crypto.randomUUID(), scope,
            name: receipts.length < targets.length ? `${receipts.length} of ${targets.length} requests tracked`
              : snapshot ? "Bulk volume snapshot deletion" : "Bulk volume deletion",
          };
          if (snapshot) {
            const tracked = volumeSnapshotDeleteBatchTargets.safeParse(receipts);
            if (tracked.success) registerOperation({ ...details, kind: "volume-snapshot-delete-batch", targets: tracked.data });
          } else {
            const tracked = volumeDeleteBatchTargets.safeParse(receipts);
            if (tracked.success) registerOperation({ ...details, kind: "volume-delete-batch", targets: tracked.data });
          }
        }

        // A slow or failed inventory refresh must not delay partial results.
        const refresh = Promise.resolve().then(onComplete).catch(() => undefined);
        if (issues.size) {
          startTransition(() => {
            setOutcome({ accepted: (outcome?.accepted ?? 0) + accepted, issues });
          });
          return;
        }
        await refresh;
        startTransition(() => {
          onOpenChange(false);
          void onDeleteSuccess?.();
        });
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={(event) =>
        onCloseAutoFocus(event, deletionAccepted.current)
      }
      onOpenChange={(open) => !open && !inFlight.current && onOpenChange(false)}
      title={outcome ? "Deletion results" : `Delete ${kind}s?`}
      description={outcome ? (
        <span ref={summaryRef} tabIndex={-1}>
          {outcome.accepted} of {resources.length} deletion requests accepted.
        </span>
      ) : snapshot
        ? "This permanently removes the selected point-in-time copies. Volumes already created from them are not affected."
        : "This permanently removes the selected volumes. Volumes with attachments, snapshots, or group membership must be cleaned up first."}
      cancelLabel={outcome ? "Close" : "Cancel"}
      confirmLabel={outcome ? `Retry ${targets.length} ${targets.length === 1 ? "request" : "requests"}` : `Delete ${kind}s`}
      pendingLabel="Deleting"
      pending={pending}
      confirmDisabled={limitExceeded || !targets.length}
      hideConfirm={Boolean(outcome && !targets.length)}
      error={limitExceeded ? `Select up to ${MAX_CINDER_DELETE_BATCH_SIZE} ${kind}s per deletion.` : error}
      variant="destructive"
      onConfirm={confirm}
    >
      <ul
        aria-label={outcome ? "Unresolved deletion requests" : `Selected ${kind}s`}
        tabIndex={outcome ? 0 : undefined}
        className="max-h-[min(9rem,25dvh)] divide-y overflow-y-auto rounded-md border px-3 text-sm wrap-anywhere"
      >
        {resources.map(({ id, name }) => {
          const issue = outcome?.issues.get(id);
          if (outcome && !issue) return null;
          return (
            <li key={id} className="py-2">
              <p className={issue ? "font-medium" : undefined}>{name || id}</p>
              {issue && (
                <p className="text-muted-foreground">
                  {issue.state === "unconfirmed"
                    ? `Unconfirmed. Check this ${kind}'s status before trying again.`
                    : `Rejected${issue.retryable ? " (retry available)" : ""}. ${issue.message}`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </MutationConfirmationDialog>
  );
}
