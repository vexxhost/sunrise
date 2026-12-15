"use client";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import type { useS3ObjectRemoval } from "@/hooks/useS3ObjectRemoval";

type Removal = ReturnType<typeof useS3ObjectRemoval>;

export function ObjectRemovalDialog({ removal }: { removal: Removal }) {
  const { targets } = removal;
  const folder = targets.length === 1 && targets[0].kind === "folder";
  return (
    <MutationConfirmationDialog
      open={removal.dialogOpen}
      onOpenChange={(open) => !open && removal.close()}
      onCloseAutoFocus={removal.onCloseAutoFocus}
      onConfirm={removal.confirm}
      pending={removal.pending}
      title={
        targets.length === 1
          ? folder
            ? "Remove folder?"
            : "Remove item?"
          : "Remove selected?"
      }
      description={
        folder
          ? "This will remove this folder and all items inside it."
          : targets.length === 1
            ? "This will remove this item."
            : "This will remove the selected items. Selected folders include all items inside them."
      }
      confirmLabel="Remove"
      pendingLabel="Removing"
      error={removal.error}
      variant="destructive"
    >
      <div className="max-h-64 overflow-auto rounded-md border p-3 text-sm">
        {targets.slice(0, 10).map((target) => (
          <div
            key={`${target.kind}:${target.fullPath}`}
            className="flex gap-2 text-xs"
          >
            <span className="shrink-0 text-muted-foreground">
              {target.kind === "folder" ? "Folder" : "Item"}
            </span>
            <span className="min-w-0 wrap-anywhere font-mono">
              {target.fullPath}
            </span>
          </div>
        ))}
        {targets.length > 10 && (
          <div className="mt-2 text-muted-foreground">
            and {targets.length - 10} more
          </div>
        )}
      </div>
    </MutationConfirmationDialog>
  );
}

export function ObjectRemovalNotice({ removal }: { removal: Removal }) {
  const { outcome, refreshFailed } = removal;
  if (!outcome || removal.dialogOpen) return null;
  const interruption = outcome === "unknown" ? undefined : outcome.interruption;
  const uncertain =
    outcome === "unknown" || Boolean(interruption && !interruption.rejection);
  const variant =
    uncertain || refreshFailed
      ? "warning"
      : interruption?.rejection || outcome.errors.length
        ? "error"
        : "success";
  return (
    <MutationAlert variant={variant}>
      <div className="space-y-1 wrap-anywhere">
        {outcome === "unknown" ? (
          <p>Object Storage did not confirm the removal request.</p>
        ) : (
          <>
            <p>
              {!outcome.deleted && !outcome.errors.length && !interruption
                ? "No objects were found to remove."
                : `Removed ${outcome.deleted} ${outcome.deleted === 1 ? "object" : "objects"}.`}
            </p>
            {outcome.errors.length > 0 && (
              <p>
                {outcome.errors.length}{" "}
                {outcome.errors.length === 1 ? "object was" : "objects were"}{" "}
                not removed.{" "}
                <span className="font-mono">{outcome.errors[0].key}</span>:{" "}
                {outcome.errors[0].error}
              </p>
            )}
            {interruption ? (
              <p>
                {interruption.rejection
                  ? `${interruption.rejection} Rejected: ${interruption.count}.`
                  : `Removal unconfirmed for ${interruption.count} ${interruption.count === 1 ? "object" : "objects"}.`}
                {interruption.notAttempted > 0 &&
                  ` Not attempted: ${interruption.notAttempted}.`}
              </p>
            ) : null}
          </>
        )}
        {refreshFailed ? <p>The object list could not be refreshed.</p> : null}
        {uncertain || refreshFailed ? (
          <p>Check what remains before starting another removal.</p>
        ) : null}
      </div>
    </MutationAlert>
  );
}
