"use client";

import { useRef, useState, useTransition } from "react";

import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  instanceLifecycleOperations,
  type SimpleInstanceLifecycleKind,
} from "@/lib/operation-messages";
import {
  deleteServerAction,
  runServerLifecycleAction,
} from "@/lib/openstack/nova-actions";
import {
  novaLifecycleBatchTargets,
  novaLifecycleReceipt,
  type NovaLifecycleBatchTarget,
} from "@/lib/openstack/nova-lifecycle-receipts";
import { novaLifecycleSubmissionFailure } from "@/lib/openstack/nova-lifecycle-submission";
import {
  MAX_SERVER_LOCK_REASON_LENGTH,
  type ServerLifecycleAction,
} from "@/lib/openstack/server-lifecycle";
import type { Server } from "@/types/openstack";

export type InstanceMutationKind = ServerLifecycleAction | "delete";

const trackedActions: Partial<
  Record<InstanceMutationKind, SimpleInstanceLifecycleKind>
> = {
  start: "instance-start",
  stop: "instance-stop",
  pause: "instance-pause",
  unpause: "instance-unpause",
  suspend: "instance-suspend",
  resume: "instance-resume",
  lock: "instance-lock",
  unlock: "instance-unlock",
  delete: "instance-delete",
  shelve: "instance-shelve",
  unshelve: "instance-unshelve",
  "soft-reboot": "instance-reboot",
  "hard-reboot": "instance-reboot",
};

const ACTION_COPY: Record<
  InstanceMutationKind,
  {
    title: string;
    description: string;
    confirmLabel: string;
    pendingLabel: string;
    destructive?: boolean;
  }
> = {
  start: {
    title: "Start instances?",
    description: "Nova will power on the selected stopped instances.",
    confirmLabel: "Start",
    pendingLabel: "Starting",
  },
  stop: {
    title: "Stop instances?",
    description:
      "Nova will request a clean shutdown. Work stored only in memory will be lost.",
    confirmLabel: "Stop",
    pendingLabel: "Stopping",
  },
  pause: {
    title: "Pause instances?",
    description:
      "The guests stop responding until unpaused. Their state stays in memory and resources remain allocated.",
    confirmLabel: "Pause",
    pendingLabel: "Pausing",
  },
  unpause: {
    title: "Unpause instances?",
    description: "The paused guests continue from their in-memory state.",
    confirmLabel: "Unpause",
    pendingLabel: "Unpausing",
  },
  suspend: {
    title: "Suspend instances?",
    description:
      "Nova saves guest memory to disk and stops the selected instances. Their resources remain allocated.",
    confirmLabel: "Suspend",
    pendingLabel: "Suspending",
  },
  resume: {
    title: "Resume instances?",
    description:
      "Nova restores the saved guest state and resumes the suspended instances.",
    confirmLabel: "Resume",
    pendingLabel: "Resuming",
  },
  shelve: {
    title: "Shelve instances?",
    description:
      "Shelving stops the selected instances. Data held only in memory is lost, and local ephemeral disk data may be lost when Nova offloads the instance. Attached volumes stay associated. Compute capacity is released after offload.",
    confirmLabel: "Shelve",
    pendingLabel: "Shelving",
  },
  unshelve: {
    title: "Unshelve instances?",
    description:
      "Nova restores and starts the instances. Offloaded instances may start on a different host, subject to quota and available capacity.",
    confirmLabel: "Unshelve",
    pendingLabel: "Unshelving",
  },
  lock: {
    title: "Lock instances?",
    description:
      "Nova will block most changes by non-admin users. Locking does not stop or suspend the instances.",
    confirmLabel: "Lock",
    pendingLabel: "Locking",
  },
  unlock: {
    title: "Unlock instances?",
    description:
      "Nova will remove the lock without changing the instance power state.",
    confirmLabel: "Unlock",
    pendingLabel: "Unlocking",
  },
  "soft-reboot": {
    title: "Reboot instances?",
    description:
      "A graceful reboot asks each guest operating system to restart cleanly.",
    confirmLabel: "Reboot",
    pendingLabel: "Rebooting",
  },
  "hard-reboot": {
    title: "Force reboot instances?",
    description:
      "A forced reboot is equivalent to cycling power and can cause data loss.",
    confirmLabel: "Force reboot",
    pendingLabel: "Rebooting",
    destructive: true,
  },
  delete: {
    title: "Delete instances?",
    description:
      "This removes the selected instances. Attached volumes follow their delete-on-termination settings.",
    confirmLabel: "Delete instances",
    pendingLabel: "Deleting",
    destructive: true,
  },
};

interface InstanceLifecycleDialogProps {
  action: InstanceMutationKind;
  instances: Server[];
  onComplete: (
    action: InstanceMutationKind,
    acceptedInstances: Server[],
  ) => Promise<void> | void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  projectId?: string;
  regionId?: string;
}

type FailedTarget = ReturnType<typeof novaLifecycleSubmissionFailure> & {
  instance: Server;
};

export function InstanceLifecycleDialog({
  action,
  instances,
  onComplete,
  onClose,
  onCloseAutoFocus,
  projectId,
  regionId,
}: InstanceLifecycleDialogProps) {
  const { registerOperation } = useOperations();
  const [lockReason, setLockReason] = useState("");
  const [isPending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [outcome, setOutcome] = useState<{
    accepted: number;
    failures: FailedTarget[];
  } | null>(null);

  const copy = ACTION_COPY[action];
  const operationKind = trackedActions[action];
  const visibleInstances = outcome
    ? outcome.failures.map(({ instance }) => instance)
    : instances;
  const targets = outcome
    ? outcome.failures
        .filter(({ retryable }) => retryable)
        .map(({ instance }) => instance)
    : instances;

  const handleConfirm = () => {
    if (inFlight.current || !targets.length || !projectId || !regionId) return;

    inFlight.current = true;
    startTransition(async () => {
      const results = await Promise.allSettled(
        targets.map(async (instance) =>
          action === "delete"
            ? deleteServerAction({ projectId, regionId }, instance.id)
            : runServerLifecycleAction(
                { projectId, regionId },
                instance.id,
                action,
                action === "lock"
                  ? { lockReason }
                  : action === "unlock"
                    ? { expectedLockReason: instance.locked_reason }
                    : undefined,
              ),
        ),
      );
      const failures =
        outcome?.failures.filter(({ retryable }) => !retryable) ?? [];
      const receipts: NovaLifecycleBatchTarget[] = [];
      const acceptedInstances = targets.filter((instance, index) => {
        const request = results[index];
        const label = instance.name || instance.id;
        if (request.status === "fulfilled") {
          const result = request.value;
          if (result.ok) {
            if (
              targets.length === 1 &&
              operationKind &&
              result.requestId &&
              result.scope.regionId
            ) {
              registerOperation({
                kind: operationKind,
                resourceId: instance.id,
                name: label,
                scope: {
                  regionId: result.scope.regionId,
                  projectId: result.scope.projectId,
                },
                requestId: result.requestId,
              });
            } else if (
              operationKind &&
              result.scope.regionId === regionId &&
              normalizeMutationProjectId(result.scope.projectId) ===
                normalizeMutationProjectId(projectId)
            ) {
              const receipt = novaLifecycleReceipt.safeParse({
                id: instance.id,
                requestId: result.requestId,
              });
              if (receipt.success) receipts.push(receipt.data);
            }
            return true;
          }
          failures.push({
            instance,
            ...novaLifecycleSubmissionFailure(result.error),
          });
        } else {
          failures.push({ instance, ...novaLifecycleSubmissionFailure() });
        }
        return false;
      });
      try {
        if (targets.length > 1 && operationKind) {
          const batchTargets = novaLifecycleBatchTargets.safeParse(receipts);
          if (batchTargets.success) {
            registerOperation({
              kind: "instance-lifecycle-batch",
              action: instanceLifecycleOperations[operationKind].action,
              resourceId: crypto.randomUUID(),
              name:
                receipts.length < targets.length
                  ? `${receipts.length} of ${targets.length} requests tracked`
                  : `Bulk ${copy.confirmLabel.toLowerCase()}`,
              scope: { projectId, regionId },
              targets: batchTargets.data,
            });
          }
        }
        try {
          await onComplete(action, acceptedInstances);
        } catch {
          // A failed refresh must not make an accepted request retryable.
        }
        if (failures.length) {
          setOutcome({
            accepted: (outcome?.accepted ?? 0) + acceptedInstances.length,
            failures,
          });
        } else {
          onClose();
        }
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      title={copy.title}
      description={copy.description}
      confirmLabel={
        outcome && targets.length
          ? "Retry rejected requests"
          : copy.confirmLabel
      }
      confirmDisabled={!targets.length || !projectId || !regionId}
      cancelLabel={outcome ? "Close" : "Cancel"}
      pendingLabel={copy.pendingLabel}
      pending={isPending}
      error={
        outcome ? (
          <div className="max-h-36 space-y-1 overflow-y-auto wrap-anywhere">
            {outcome.accepted > 0 ? (
              <p>
                {outcome.accepted} of {instances.length} requests accepted.
              </p>
            ) : null}
            {outcome.failures.map(({ instance, message }) => (
              <p key={instance.id}>
                {instance.name || instance.id}: {message}
              </p>
            ))}
          </div>
        ) : !projectId || !regionId ? (
          "Select a project and region before changing instances."
        ) : null
      }
      variant={copy.destructive ? "destructive" : "default"}
      onConfirm={handleConfirm}
    >
      <div className="max-h-36 overflow-y-auto rounded-md border px-3 py-2 text-sm">
        {visibleInstances.map((instance) => (
          <div key={instance.id} className="truncate py-1">
            {instance.name || instance.id}
            {action === "unlock" && instance.locked_reason ? (
              <p className="wrap-anywhere whitespace-normal text-muted-foreground">
                {instance.locked_reason}
              </p>
            ) : null}
          </div>
        ))}
      </div>
      {action === "lock" ? (
        <div className="space-y-2">
          <Label htmlFor="instance-lock-reason">Lock reason (optional)</Label>
          <Input
            id="instance-lock-reason"
            maxLength={MAX_SERVER_LOCK_REASON_LENGTH}
            value={lockReason}
            onChange={(event) => setLockReason(event.target.value)}
            disabled={isPending || !targets.length}
          />
        </div>
      ) : null}
    </MutationConfirmationDialog>
  );
}
