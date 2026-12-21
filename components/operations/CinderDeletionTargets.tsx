import { useId } from "react";
import {
  ResourceDetailFact,
  ResourceDetailId,
  ResourceDiagnostics,
} from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  cinderDiagnosticLink,
  isIncompleteCinderDeletionBatch,
  type CinderDeletionBatch,
} from "@/lib/openstack/cinder-operation-diagnostics";
import { NotificationStateIcon } from "./NotificationStateIcon";

const groups = [
  { outcome: "failed", state: "failed", label: "Failed" },
  { outcome: "unverified", state: "unverified", label: "Not verified" },
  { outcome: undefined, state: "pending", label: "In progress" },
  { outcome: "succeeded", state: "succeeded", label: "Deleted" },
] as const;

export function CinderDeletionTargets({
  message,
}: {
  message: CinderDeletionBatch;
}) {
  const id = useId();
  const resource =
    message.kind === "volume-snapshot-delete-batch" ? "Snapshot" : message.kind === "volume-backup-delete-batch" ? "Backup" : "Volume";

  return (
    <ResourceDiagnostics
      key={message.key}
      initiallyOpen={isIncompleteCinderDeletionBatch(message)}
      label={`Tracked deletions (${message.targets.length})`}
    >
      {groups.map(({ outcome, state, label }) => {
        const targets = message.targets.filter(
          (target) => target.outcome === outcome,
        );
        if (!targets.length) return null;

        const heading = `${id}-${state}`;
        return (
          <section key={state} aria-labelledby={heading} className="space-y-2">
            <h3
              id={heading}
              className="flex items-center gap-2 text-sm font-semibold"
            >
              <NotificationStateIcon state={state} />
              {label}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                ({targets.length})
              </span>
            </h3>
            <ul className="divide-y border-y">
              {targets.map((target) => {
                const { id, requestId } = target;
                const backupName = "backupName" in target && typeof target.backupName === "string" ? target.backupName : null;
                const diagnostic =
                  outcome === "failed"
                    ? cinderDiagnosticLink({ resourceId: id, requestId })
                    : undefined;
                return (
                  <li key={id} className="min-w-0 space-y-2 px-1 py-2.5">
                    {backupName ? <p className="text-sm font-medium wrap-anywhere">{backupName}</p> : null}
                    <dl className="grid min-w-0 gap-2 sm:grid-cols-2 sm:gap-4">
                      <ResourceDetailFact label={`${resource} ID`}>
                        <ResourceDetailId
                          id={id}
                          label={`Copy ${resource.toLowerCase()} ID`}
                        />
                      </ResourceDetailFact>
                      {requestId && (
                        <ResourceDetailFact label="Request ID">
                          <ResourceDetailId
                            id={requestId}
                            label="Copy request ID"
                          />
                        </ResourceDetailFact>
                      )}
                    </dl>
                    {diagnostic && (
                      <ResourceLink
                        href={diagnostic.href}
                        prefetch={false}
                        className="inline-block text-xs"
                      >
                        {diagnostic.actionLabel}
                      </ResourceLink>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </ResourceDiagnostics>
  );
}
