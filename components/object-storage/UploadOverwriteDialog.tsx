"use client";

import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { S3UploadFile } from "@/lib/s3/upload-batch";

export type UploadOverwritePlan = { scope: string; files: S3UploadFile[]; conflicts: string[] };

export function UploadOverwriteDialog({ plan, onCancel, onConfirm }: {
  plan: UploadOverwritePlan | null;
  onCancel: () => void;
  onConfirm: (files: S3UploadFile[]) => void;
}) {
  return (
    <Dialog open={!!plan} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Overwrite existing objects?</DialogTitle>
          <DialogDescription>
            These upload targets already exist or repeat in the upload queue.
            Confirm before replacing them.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-64 overflow-auto rounded-md border p-3 text-sm">
          {plan?.conflicts.slice(0, 10).map((key) => (
            <div key={key} className="wrap-anywhere font-mono text-xs">{key}</div>
          ))}
          {plan && plan.conflicts.length > 10 && (
            <div className="mt-2 text-muted-foreground">and {plan.conflicts.length - 10} more</div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="button" onClick={() => { if (plan) onConfirm(plan.files); }}>
            <Upload aria-hidden />
            Overwrite
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
