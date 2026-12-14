"use client";

import { useEffect, useRef } from "react";
import { RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function OctaviaMutationReloadDialog({
  title,
  reason,
  error,
  confirmLabel = "Reload and close",
  pending,
  onClose,
  onCloseAutoFocus,
  onReload,
}: {
  title: string;
  reason: string;
  error?: string | null;
  confirmLabel?: string;
  pending: boolean;
  onClose: () => void;
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onReload: () => void;
}) {
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!pending) noticeRef.current?.focus();
  }, [pending, reason]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription ref={noticeRef} tabIndex={-1}>
            {reason}
          </DialogDescription>
        </DialogHeader>
        {error ? <MutationAlert>{error}</MutationAlert> : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            Close dialog
          </Button>
          <Button type="button" loading={pending} onClick={onReload}>
            <RefreshCw />
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
