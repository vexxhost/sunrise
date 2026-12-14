"use client";

import { useRef, useState, useTransition } from "react";
import { LockKeyhole, LockKeyholeOpen, RefreshCw } from "lucide-react";

import { DetailSection } from "@/components/Instance/DetailFields";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  addShareDeletionLockAction,
  removeShareDeletionLockAction,
} from "@/lib/openstack/manila-actions";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import type { MutationScope } from "@/lib/mutations";
import type { ManilaShareDeletionLock } from "@/types/openstack";

function lockContextLabel(context: string) {
  switch (context) {
    case "admin":
      return "Administrator";
    case "service":
      return "Service";
    case "user":
      return "Project user";
    default:
      return context || "Unknown";
  }
}

export function ShareDeletionLocks({
  canAdd,
  failed,
  fetching,
  locks,
  onRefresh,
  scope,
  shareId,
}: {
  canAdd: boolean;
  failed: boolean;
  fetching: boolean;
  locks?: ManilaShareDeletionLock[];
  onRefresh: () => Promise<unknown>;
  scope: MutationScope;
  shareId: string;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const [dialog, setDialog] = useState<"add" | ManilaShareDeletionLock | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const adding = dialog === "add";
  const command = adding ? "Add deletion lock" : "Remove deletion lock";

  const open = (
    next: NonNullable<typeof dialog>,
    trigger: HTMLButtonElement,
  ) => {
    triggerRef.current = trigger;
    setError(null);
    setReason("");
    setDialog(next);
  };
  const submit = () => {
    if (!dialog || pending) return;
    startTransition(async () => {
      setError(null);
      const result =
        dialog === "add"
          ? await addShareDeletionLockAction(scope, shareId, reason)
          : await removeShareDeletionLockAction(scope, shareId, dialog.id);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (!adding) triggerRef.current = null;
      await onRefresh();
      startTransition(() => setDialog(null));
    });
  };

  return (
    <DetailSection
      title="Deletion locks"
      headingRef={headingRef}
      actions={
        <Button
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          disabled={!canAdd || !locks || failed}
          onClick={(event) => open("add", event.currentTarget)}
        >
          <LockKeyhole />
          Add deletion lock
        </Button>
      }
    >
      {failed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          Could not load deletion locks.
          <Button
            variant="outline"
            size="sm"
            loading={fetching}
            onClick={() => void onRefresh()}
          >
            <RefreshCw />
            Retry
          </Button>
        </div>
      ) : null}
      {locks?.length ? (
        <ul className="divide-y">
          {locks.map((lock) => (
            <li
              key={lock.id}
              className="flex items-start justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="whitespace-pre-wrap break-words text-sm">
                  {lock.lock_reason || "No reason recorded"}
                </p>
                <p className="break-words text-xs text-muted-foreground">
                  {lockContextLabel(lock.lock_context)}
                  {lock.created_at ? (
                    <> &middot; {formatUtcTimestamp(lock.created_at)}</>
                  ) : null}
                </p>
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Remove deletion lock"
                aria-haspopup="dialog"
                title="Remove deletion lock"
                disabled={failed}
                onClick={(event) => open(lock, event.currentTarget)}
              >
                <LockKeyholeOpen />
              </Button>
            </li>
          ))}
        </ul>
      ) : !failed ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          {locks
            ? "No deletion locks in this project."
            : "Loading deletion locks."}
        </p>
      ) : null}
      {dialog ? (
        <MutationConfirmationDialog
          open
          title={command}
          confirmLabel={command}
          pending={pending}
          description={
            adding
              ? "This lock prevents permanent deletion and moving the share to the recycle bin."
              : "Remove this lock only. Other locks will still prevent deletion."
          }
          onOpenChange={(next) => !next && setDialog(null)}
          onCloseAutoFocus={onCloseAutoFocus}
          onConfirm={submit}
          error={error}
        >
          {adding ? (
            <div className="space-y-1.5">
              <Label htmlFor="share-deletion-lock-reason">
                Reason (optional)
              </Label>
              <Textarea
                id="share-deletion-lock-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={1023}
                disabled={pending}
              />
            </div>
          ) : dialog.lock_reason ? (
            <p className="whitespace-pre-wrap break-words text-sm">
              {dialog.lock_reason}
            </p>
          ) : null}
        </MutationConfirmationDialog>
      ) : null}
    </DetailSection>
  );
}
