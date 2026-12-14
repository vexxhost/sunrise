"use client";

import { useRef, useState, useTransition } from "react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { deleteSnapshotAction, deleteVolumeAction } from "@/lib/openstack/cinder-actions";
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
  const [submitted, setSubmitted] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const remaining = resources.filter(({ id }) => !submitted.includes(id));
  const limitExceeded = remaining.length > MAX_CINDER_DELETE_BATCH_SIZE;
  const snapshot = kind === "snapshot";
  const batch = resources.length > 1;

  const confirm = () => {
    if (pending || limitExceeded || !remaining.length) return;
    if (!projectId || !regionId) {
      setError(`Select a project and region before deleting ${kind}s.`);
      return;
    }
    startTransition(async () => {
      setError(null);
      const scope = { projectId, regionId };
      const remove = snapshot ? deleteSnapshotAction : deleteVolumeAction;
      const results = await Promise.allSettled(remaining.map(({ id }) => remove(scope, id)));
      const failures: string[] = [];
      const accepted: string[] = [];
      const receipts: { id: string; sourceId?: string; requestId?: string }[] = [];
      for (const [index, result] of results.entries()) {
        const { id, name, sourceId } = remaining[index];
        const label = name || id;
        if (result.status === "rejected") {
          failures.push(`${label}: Could not confirm the request. Check the ${kind} status before retrying.`);
          continue;
        }
        const response = result.value;
        if (!response.ok) {
          failures.push(batch ? `${label}: ${response.error.message}` : response.error.message);
          continue;
        }
        accepted.push(id);
        if (response.scope.regionId !== regionId ||
          normalizeMutationProjectId(response.scope.projectId) !== normalizeMutationProjectId(projectId)) continue;
        const requestId = volumeDeleteReceipt.shape.requestId.safeParse(response.requestId).data;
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
          name: receipts.length < remaining.length ? `${receipts.length} of ${remaining.length} requests tracked`
            : snapshot ? "Bulk volume snapshot deletion" : "Bulk volume deletion",
        };
        if (snapshot) {
          const targets = volumeSnapshotDeleteBatchTargets.safeParse(receipts);
          if (targets.success) registerOperation({ ...details, kind: "volume-snapshot-delete-batch", targets: targets.data });
        } else {
          const targets = volumeDeleteBatchTargets.safeParse(receipts);
          if (targets.success) registerOperation({ ...details, kind: "volume-delete-batch", targets: targets.data });
        }
      }

      if (accepted.length) deletionAccepted.current = true;
      if (failures.length) {
        if (accepted.length) setSubmitted((current) => [...current, ...accepted]);
        if (accepted.length || snapshot) void onComplete();
        const prefix = accepted.length ? `${accepted.length} of ${remaining.length} requests accepted. ` : "";
        setError(prefix + failures.slice(0, 3).join(" ") +
          (failures.length > 3 ? ` ${failures.length - 3} other requests were not accepted.` : ""));
        return;
      }
      await onComplete();
      startTransition(() => {
        onOpenChange(false);
        void onDeleteSuccess?.();
      });
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={(event) =>
        onCloseAutoFocus(event, deletionAccepted.current)
      }
      onOpenChange={(open) => !open && onOpenChange(false)}
      title={`Delete ${kind}s?`}
      description={snapshot
        ? "This permanently removes the selected point-in-time copies. Volumes already created from them are not affected."
        : "This permanently removes the selected volumes. Volumes with attachments, snapshots, or group membership must be cleaned up first."}
      confirmLabel={`Delete ${kind}s`}
      pendingLabel="Deleting"
      pending={pending}
      confirmDisabled={limitExceeded || !remaining.length}
      error={limitExceeded ? `Select up to ${MAX_CINDER_DELETE_BATCH_SIZE} ${kind}s per deletion.` : error}
      variant="destructive"
      onConfirm={confirm}
    >
      <div className="max-h-36 overflow-y-auto rounded-md border px-3 py-2 text-sm">
        {remaining.map(({ id, name }) => <div key={id} className="truncate py-1">{name || id}</div>)}
      </div>
    </MutationConfirmationDialog>
  );
}
