"use client";

import { useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { couldBeUnconfirmedOpenStackWrite, type MutationIssue } from "@/lib/mutations";
import type { OperationScope } from "@/lib/operation-messages";
import { deleteCinderBackup, deleteCinderBackupBatch } from "@/lib/openstack/cinder-backup-delete-actions";
import type { CinderBackupInventoryPage } from "@/lib/openstack/cinder-backup-filter";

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
  const [locked, setLocked] = useState(false);
  const [issues, setIssues] = useState<MutationIssue[]>([]);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  const bulk = backups.length > 1;

  function confirm() {
    if (submitting.current || locked || !backups.length) return;
    submitting.current = true;
    startTransition(async () => {
      setError(null);
      const request = bulk
        ? deleteCinderBackupBatch(scope, { backupIds: backups.map(({ id }) => id), inventory })
        : deleteCinderBackup(scope, { backupId: backups[0].id, inventory });
      const result = await request.catch(() => null);
      if (!result || (result.ok && !result.scope.regionId) ||
        (!result.ok && (couldBeUnconfirmedOpenStackWrite(result.error) ||
          (result.error.requestAttempted !== false && result.error.status === 408)))) {
        setLocked(true);
        setError("Could not confirm submission. Refresh Backups and check the status before trying again.");
        return;
      }
      if (!result.ok) {
        setError(result.error.message);
        submitting.current = false;
        return;
      }
      const active = { projectId: result.scope.projectId, regionId: result.scope.regionId ?? regionId };
      void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volume-backups"] });
      if (Array.isArray(result.data)) {
        if (result.data.length) registerOperation({
          kind: "volume-backup-delete-batch", resourceId: crypto.randomUUID(), targets: result.data, scope: active,
          name: result.data.length === backups.length ? "Bulk backup deletion" : `${result.data.length} of ${backups.length} requests accepted`,
        });
        if (result.issues?.length) {
          setLocked(true);
          setIssues(result.issues);
          setError(`${result.data.length} of ${backups.length} deletion requests accepted. Review the remaining backups before retrying.`);
          return;
        }
      } else {
        const { id, sourceId, backupName } = result.data;
        registerOperation({
          kind: "volume-backup-delete", resourceId: id, sourceId, backupName, name: backupName ?? "Unnamed backup",
          requestId: result.requestId, scope: active,
        });
      }
      startTransition(onClose);
    });
  }

  return (
    <MutationConfirmationDialog open title={bulk ? `Delete ${backups.length} backups?` : "Delete backup?"}
      confirmLabel={bulk ? `Delete ${backups.length} backups` : "Delete backup"} pendingLabel="Deleting"
      description={bulk
        ? "This permanently removes the selected backups. Source volumes and any volumes already restored from them are not affected."
        : "This permanently removes the backup. The source volume and any volumes already restored from it are not affected."}
      cancelLabel={locked ? "Close" : "Cancel"} confirmDisabled={locked} pending={pending} error={error} variant="destructive"
      onConfirm={confirm} onCloseAutoFocus={onCloseAutoFocus} onOpenChange={(open) => !open && onClose()}>
      <ul className="min-w-0 max-h-40 divide-y overflow-y-auto">
        {(issues.length ? backups.filter(({ id }) => issues.some(({ resource }) => resource === id)) : backups).map(({ id, name }) => (
          <li key={id} className="min-w-0 space-y-1 py-2">
            <p className="text-sm font-medium wrap-anywhere">{name}</p>
            {bulk ? <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{id}</p>
              : <ResourceDetailId id={id} label="Copy backup ID" />}
            {issues.length ? <p className="text-sm text-muted-foreground">{issues.find(({ resource }) => resource === id)?.message}</p> : null}
          </li>
        ))}
      </ul>
    </MutationConfirmationDialog>
  );
}
