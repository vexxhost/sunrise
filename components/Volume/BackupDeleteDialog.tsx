"use client";

import { useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { MutationSubmissionIssues, MutationSubmissionSummary } from "@/components/mutations/MutationSubmissionResults";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import type { OperationScope } from "@/lib/operation-messages";
import { deleteCinderBackup, deleteCinderBackupBatch } from "@/lib/openstack/cinder-backup-delete-actions";
import type { CinderBackupInventoryPage } from "@/lib/openstack/cinder-backup-filter";
import { classifyMutationSubmission, type MutationSubmissionIssue } from "@/lib/openstack/mutation-submission";

export function BackupDeleteDialog({ backups, inventory, scope, onClose, onCloseAutoFocus }: {
  backups: { id: string; name: string }[];
  inventory: CinderBackupInventoryPage;
  scope: OperationScope;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { regionId, projectId } = scope;
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{
    accepted: number;
    issues: Map<string, MutationSubmissionIssue>;
  } | null>(null);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  const bulk = backups.length > 1;

  async function submitSelection() {
    if (bulk) return deleteCinderBackupBatch(scope, { backupIds: backups.map(({ id }) => id), inventory });
    const result = await deleteCinderBackup(scope, { backupId: backups[0].id, inventory });
    return result.ok ? { ...result, data: [result.data], issues: undefined } : result;
  }

  function confirm() {
    if (submitting.current || pending || outcome || !backups.length) return;
    submitting.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const [response] = await Promise.allSettled([submitSelection()]);
        const submission = classifyMutationSubmission(response, scope);
        if (submission.state === "rejected") {
          setError(submission.message);
          return;
        }
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volume-backups"] });
        if (submission.state === "unconfirmed") {
          setOutcome({ accepted: 0, issues: new Map(backups.map(({ id }) => [id, submission])) });
          return;
        }
        const { result } = submission;
        const active = { regionId, projectId: result.scope.projectId };
        if (bulk && result.data.length) {
          registerOperation({
            kind: "volume-backup-delete-batch", resourceId: crypto.randomUUID(), targets: result.data, scope: active,
            name: result.data.length === backups.length ? "Bulk backup deletion" : `${result.data.length} of ${backups.length} requests accepted`,
          });
        } else if (!bulk) {
          const { id, sourceId, backupName } = result.data[0];
          registerOperation({
            kind: "volume-backup-delete", resourceId: id, sourceId, backupName, name: backupName ?? "Unnamed backup",
            requestId: result.requestId, scope: active,
          });
        }
        if (result.issues?.length) {
          const issues = new Map<string, MutationSubmissionIssue>();
          for (const { resource, state, message } of result.issues) {
            issues.set(resource, state === "rejected" ? { state, message, retryable: false } : { state });
          }
          setOutcome({ accepted: result.data.length, issues });
          return;
        }
        startTransition(onClose);
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <MutationConfirmationDialog open title={outcome ? "Deletion results" : bulk ? `Delete ${backups.length} backups?` : "Delete backup?"}
      confirmLabel={bulk ? `Delete ${backups.length} backups` : "Delete backup"} pendingLabel="Deleting"
      description={outcome ? (
        <MutationSubmissionSummary accepted={outcome.accepted} total={backups.length} pending={pending} requestLabel="deletion request" />
      ) : bulk
        ? "This permanently removes the selected backups. Source volumes and any volumes already restored from them are not affected."
        : "This permanently removes the backup. The source volume and any volumes already restored from it are not affected."}
      cancelLabel={outcome ? "Close" : "Cancel"} hideConfirm={Boolean(outcome)} pending={pending} error={error} variant="destructive"
      onConfirm={confirm} onCloseAutoFocus={onCloseAutoFocus} onOpenChange={(open) => !open && !submitting.current && onClose()}>
      {outcome ? (
        <MutationSubmissionIssues resources={backups} issues={outcome.issues} label="Unresolved deletion requests"
          unconfirmedMessage="Check this backup's status before trying again." showIds />
      ) : (
        <ul className="min-w-0 max-h-40 divide-y overflow-y-auto">
          {backups.map(({ id, name }) => (
            <li key={id} className="min-w-0 space-y-1 py-2">
              <p className="text-sm font-medium wrap-anywhere">{name}</p>
              {bulk ? <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{id}</p>
                : <ResourceDetailId id={id} label="Copy backup ID" />}
            </li>
          ))}
        </ul>
      )}
    </MutationConfirmationDialog>
  );
}
