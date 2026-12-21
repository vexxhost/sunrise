"use client";

import { Trash2 } from "lucide-react";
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

type MutationConfirmationDialogProps = {
  children?: React.ReactNode;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  hideConfirm?: boolean;
  cancelLabel?: string;
  description: React.ReactNode;
  error?: React.ReactNode;
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onConfirm: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending?: boolean;
  pendingLabel?: string;
  title: string;
  variant?: "default" | "destructive";
};

export function MutationConfirmationDialog({
  children,
  confirmLabel = "Confirm",
  confirmDisabled = false,
  hideConfirm = false,
  cancelLabel = "Cancel",
  description,
  error,
  onCloseAutoFocus,
  onConfirm,
  onOpenChange,
  open,
  pending = false,
  pendingLabel = "Working",
  title,
  variant = "default",
}: MutationConfirmationDialogProps) {
  const destructive = variant === "destructive";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!pending) onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        showCloseButton={!pending}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {error ? <MutationAlert>{error}</MutationAlert> : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          {!hideConfirm && (
            <Button
              type="button"
              variant={destructive ? "destructive" : "default"}
              disabled={confirmDisabled}
              loading={pending}
              onClick={() => void onConfirm()}
            >
              {destructive ? <Trash2 className="size-4" /> : null}
              {pending ? pendingLabel : confirmLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
