"use client";

import { useEffect, useRef } from "react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import type { DialogContent } from "@/components/ui/dialog";
import type { OctaviaMutationRecovery } from "@/hooks/useOctaviaMutationRecovery";
import { OctaviaMutationReloadDialog } from "./OctaviaMutationReloadDialog";

export function OctaviaComponentRecoveryDialog({
  label,
  action,
  recovery,
  error,
  pending,
  onClose,
  onCloseAutoFocus,
  onCheck,
}: {
  label: string;
  action: "create" | "edit" | "delete";
  recovery: OctaviaMutationRecovery;
  error: string | null;
  pending: boolean;
  onClose: () => void;
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onCheck: () => void;
}) {
  const noticeRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pending) noticeRef.current?.focus();
  }, [pending]);

  if (action === "delete" && recovery.kind === "unconfirmed") {
    return (
      <MutationConfirmationDialog
        open
        onOpenChange={(open) => !open && onClose()}
        onCloseAutoFocus={onCloseAutoFocus}
        title={`${label} removal unconfirmed`}
        description={
          <span ref={noticeRef} tabIndex={-1}>
            {recovery.message}
          </span>
        }
        confirmLabel="Check removal status"
        pendingLabel="Checking removal status"
        pending={pending}
        error={error}
        onConfirm={onCheck}
      />
    );
  }
  const creationUnknown =
    action === "create" && recovery.kind === "unconfirmed";
  return (
    <OctaviaMutationReloadDialog
      title={
        creationUnknown
          ? `${label} creation unconfirmed`
          : `Reload ${label.toLowerCase()} details`
      }
      reason={recovery.message}
      confirmLabel={creationUnknown ? "Refresh and close" : undefined}
      error={error}
      pending={pending}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      onReload={onCheck}
    />
  );
}
