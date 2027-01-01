"use client";

import { useRef, useState, useTransition } from "react";
import { ExternalLink } from "lucide-react";

import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import {
  MutationSubmissionIssues,
  MutationSubmissionSummary,
} from "@/components/mutations/MutationSubmissionResults";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  instanceLifecycleOperations,
  type SimpleInstanceLifecycleKind,
} from "@/lib/operation-messages";
import {
  deleteServerAction,
  runServerLifecycleAction,
} from "@/lib/openstack/nova-actions";
import { novaActivityHref } from "@/lib/openstack/nova-activity";
import type { InstanceLinkScope } from "@/lib/openstack/nova-instance-navigation";
import {
  novaLifecycleBatchTargets,
  novaLifecycleReceipt,
  type NovaLifecycleBatchTarget,
} from "@/lib/openstack/nova-lifecycle-receipts";
import {
  classifyMutationSubmission,
  mergeMutationSubmissionBatch,
  mutationSubmissionTargets,
  type MutationSubmissionBatch,
  type MutationSubmissionIssue,
} from "@/lib/openstack/mutation-submission";
import {
  MAX_SERVER_LOCK_REASON_LENGTH,
  type ServerLifecycleAction,
} from "@/lib/openstack/server-lifecycle";
import type { Server } from "@/types/openstack";

export type InstanceMutationKind = ServerLifecycleAction | "delete";
type LifecycleOutcome = MutationSubmissionBatch & { scope: InstanceLinkScope };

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
  const [outcome, setOutcome] = useState<LifecycleOutcome | null>(null);

  const copy = ACTION_COPY[action];
  const operationKind = trackedActions[action];
  const targets = mutationSubmissionTargets(instances, outcome);

  const handleConfirm = () => {
    if (inFlight.current || isPending || !targets.length || !projectId || !regionId) return;

    inFlight.current = true;
    startTransition(async () => {
      try {
        const scope = outcome?.scope ?? { projectId, regionId };
        const results = await Promise.allSettled(
          targets.map(async (instance) =>
            action === "delete"
              ? deleteServerAction(scope, instance.id)
              : runServerLifecycleAction(
                  scope,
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
        const issues = new Map<string, MutationSubmissionIssue>();
        const receipts: NovaLifecycleBatchTarget[] = [];
        const acceptedInstances = targets.filter((instance, index) => {
          const submission = classifyMutationSubmission(results[index], scope);
          if (submission.state !== "accepted") {
            issues.set(instance.id, submission);
            return false;
          }
          const receipt = novaLifecycleReceipt.safeParse({
            id: instance.id,
            requestId: submission.result.requestId,
          });
          if (operationKind && receipt.success) {
            if (targets.length === 1) {
              registerOperation({
                kind: operationKind,
                resourceId: receipt.data.id,
                name: instance.name || instance.id,
                scope,
                requestId: receipt.data.requestId,
              });
            } else {
              receipts.push(receipt.data);
            }
          }
          return true;
        });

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
              scope,
              targets: batchTargets.data,
            });
          }
        }
        const refresh = Promise.resolve()
          .then(() => onComplete(action, acceptedInstances))
          .catch(() => undefined);
        const next = mergeMutationSubmissionBatch(outcome, targets, acceptedInstances.length, issues);
        if (next.issues.size) {
          setOutcome({ ...next, scope });
        } else {
          await refresh;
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
      title={outcome ? "Action results" : copy.title}
      description={outcome ? (
        <MutationSubmissionSummary count={outcome.confirmed} total={instances.length} pending={isPending} />
      ) : copy.description}
      confirmLabel={
        outcome
          ? `Retry ${targets.length} ${targets.length === 1 ? "request" : "requests"}`
          : copy.confirmLabel
      }
      confirmDisabled={!targets.length || !projectId || !regionId}
      hideConfirm={Boolean(outcome && !targets.length)}
      cancelLabel={outcome ? "Close" : "Cancel"}
      pendingLabel={copy.pendingLabel}
      pending={isPending}
      error={
        !projectId || !regionId ? (
          "Select a project and region before changing instances."
        ) : null
      }
      variant={copy.destructive ? "destructive" : "default"}
      onConfirm={handleConfirm}
    >
      {outcome ? (
        <MutationSubmissionIssues
          resources={instances}
          issues={outcome.issues}
          unconfirmedMessage={action === "delete"
            ? "Refresh Instances and check whether this instance still exists before trying again."
            : "Check instance Activity before trying again."}
          renderUnconfirmedAction={action !== "delete"
            ? ({ id, name }) => (
                <ResourceLink
                  href={novaActivityHref(id, undefined, outcome.scope)}
                  target="_blank"
                  rel="noopener noreferrer"
                  prefetch={false}
                  aria-label={`View activity for ${name || id} (opens in a new tab)`}
                  className="inline-flex min-h-6 items-center gap-1 text-xs underline"
                >
                  View activity <ExternalLink aria-hidden="true" className="size-3" />
                </ResourceLink>
              )
            : undefined}
        />
      ) : (
        <ul aria-label="Selected instances"
          className="max-h-[min(9rem,25dvh)] divide-y overflow-y-auto rounded-md border px-3 text-sm wrap-anywhere">
          {instances.map((instance) => (
            <li key={instance.id} className="py-2">
              {instance.name || instance.id}
              {action === "unlock" && instance.locked_reason ? (
                <p className="text-muted-foreground">{instance.locked_reason}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {action === "lock" && targets.length ? (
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
