"use client";

import { useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { couldBeUnconfirmedOpenStackWrite } from "@/lib/mutations";
import type { OperationScope } from "@/lib/operation-messages";
import { deleteCinderBackup } from "@/lib/openstack/cinder-backup-delete-actions";
import type { CinderBackupInventoryPage } from "@/lib/openstack/cinder-backup-filter";

export function BackupDeleteDialog({ backup, inventory, scope, onClose, onCloseAutoFocus }: {
  backup: { id: string; name: string };
  inventory: CinderBackupInventoryPage;
  scope: OperationScope;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { regionId, projectId } = scope;
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);

  function confirm() {
    if (submitting.current || unconfirmed) return;
    submitting.current = true;
    startTransition(async () => {
      setError(null);
      const result = await deleteCinderBackup(scope, { backupId: backup.id, inventory }).catch(() => null);
      if (!result || (result.ok && !result.scope.regionId) ||
        (!result.ok && (couldBeUnconfirmedOpenStackWrite(result.error) || result.error.status === 408))) {
        setUnconfirmed(true);
        setError("Could not confirm submission. Refresh Backups and check its status before trying again.");
        return;
      }
      if (!result.ok) {
        setError(result.error.message);
        submitting.current = false;
        return;
      }
      const { id, sourceId, backupName } = result.data;
      registerOperation({
        kind: "volume-backup-delete", resourceId: id, sourceId, backupName, name: backupName ?? "Unnamed backup",
        requestId: result.requestId, scope: { projectId: result.scope.projectId, regionId: result.scope.regionId ?? regionId },
      });
      void queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volume-backups"] });
      startTransition(onClose);
    });
  }

  return (
    <MutationConfirmationDialog open title="Delete backup?" confirmLabel="Delete backup" pendingLabel="Deleting"
      description="This permanently removes the backup. The source volume and any volumes already restored from it are not affected."
      cancelLabel={unconfirmed ? "Close" : "Cancel"} confirmDisabled={unconfirmed} pending={pending} error={error} variant="destructive"
      onConfirm={confirm} onCloseAutoFocus={onCloseAutoFocus} onOpenChange={(open) => !open && onClose()}>
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium wrap-anywhere">{backup.name}</p>
        <ResourceDetailId id={backup.id} label="Copy backup ID" />
      </div>
    </MutationConfirmationDialog>
  );
}
