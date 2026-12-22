"use client";

import { useRef, useState, useTransition } from "react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { MutationSubmissionIssues, MutationSubmissionSummary } from "@/components/mutations/MutationSubmissionResults";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { deleteImageAction, updateImageAction } from "@/lib/openstack/glance-actions";
import { MAX_GLANCE_DELETE_BATCH_SIZE, summarizeGlanceImageDeletion } from "@/lib/openstack/glance-image-deletion";
import type { MutationSubmissionIssue } from "@/lib/openstack/mutation-submission";
import type { Image, ImageVisibility } from "@/types/openstack";

export type ImageMutationKind = "delete" | "edit";

interface ImageMutationDialogProps {
  action: ImageMutationKind;
  images: Image[];
  onCloseAutoFocus: (event: Event) => void;
  onComplete: (deletedCount?: number) => Promise<void> | void;
  onDeleteSuccess?: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  regionId?: string;
}

function parseTags(value: string) {
  return Array.from(
    new Set(value.split(",").map((tag) => tag.trim()).filter(Boolean)),
  );
}

export function ImageMutationDialog({
  action,
  images,
  onCloseAutoFocus,
  onComplete,
  onDeleteSuccess,
  onOpenChange,
  projectId,
  regionId,
}: ImageMutationDialogProps) {
  const { registerOperation } = useOperations();
  const image = images[0];
  const [name, setName] = useState(image?.name || "");
  const [visibility, setVisibility] = useState<ImageVisibility>(
    image?.visibility || "private",
  );
  const [minDisk, setMinDisk] = useState(String(image?.min_disk ?? 0));
  const [minRam, setMinRam] = useState(String(image?.min_ram ?? 0));
  const [tags, setTags] = useState((image?.tags ?? []).join(", "));
  const [isProtected, setIsProtected] = useState(image?.protected ?? false);
  const [isHidden, setIsHidden] = useState(image?.os_hidden ?? false);
  const [outcome, setOutcome] = useState<{
    deletedCount: number;
    issues: Map<string, MutationSubmissionIssue>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const deleting = useRef(false);
  const deleteTargets = outcome ? images.filter(({ id }) => {
    const issue = outcome.issues.get(id);
    return issue?.state === "rejected" && issue.retryable;
  }) : images;
  const limitExceeded = deleteTargets.length > MAX_GLANCE_DELETE_BATCH_SIZE;

  if (!image) return null;
  const close = () => {
    setError(null);
    onOpenChange(false);
  };

  const runDelete = () => {
    if (deleting.current || isPending || limitExceeded || !deleteTargets.length || !projectId || !regionId) return;
    const scope = { projectId, regionId };
    deleting.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const results = await Promise.allSettled(
          deleteTargets.map(async ({ id }) => deleteImageAction(scope, id)),
        );
        const { deletedCount, issues, notification } = summarizeGlanceImageDeletion(scope, deleteTargets, results);
        const remainingIssues = new Map(outcome?.issues);
        for (const { id } of deleteTargets) remainingIssues.delete(id);
        for (const [id, issue] of issues) remainingIssues.set(id, issue);
        if (notification) registerOperation(notification);

        const refresh = Promise.resolve().then(() => onComplete(deletedCount)).catch(() => undefined);
        if (remainingIssues.size) {
          setOutcome({ deletedCount: (outcome?.deletedCount ?? 0) + deletedCount, issues: remainingIssues });
          return;
        }
        await refresh;
        startTransition(() => {
          close();
          void onDeleteSuccess?.();
        });
      } finally {
        deleting.current = false;
      }
    });
  };

  if (action === "delete") {
    return (
      <MutationConfirmationDialog
        open
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={(open) => !open && !deleting.current && close()}
        title={outcome ? "Deletion results" : "Delete images?"}
        description={outcome ? (
          <MutationSubmissionSummary count={outcome.deletedCount} total={images.length} pending={isPending}
            resourceLabel="images" resultLabel="deleted" />
        ) : "This permanently removes the selected images from Glance. Protected images must be unprotected first."}
        confirmLabel={outcome ? `Retry ${deleteTargets.length} ${deleteTargets.length === 1 ? "request" : "requests"}` : "Delete images"}
        cancelLabel={outcome ? "Close" : "Cancel"}
        hideConfirm={Boolean(outcome && !deleteTargets.length)}
        pendingLabel="Deleting"
        pending={isPending}
        confirmDisabled={limitExceeded || !deleteTargets.length || !projectId || !regionId}
        error={limitExceeded ? `Select up to ${MAX_GLANCE_DELETE_BATCH_SIZE} images per deletion.`
          : !projectId || !regionId ? "Select a project and region before deleting images." : null}
        variant="destructive"
        onConfirm={runDelete}
      >
        {outcome ? (
          <MutationSubmissionIssues resources={images} issues={outcome.issues} label="Unresolved image deletions"
            unconfirmedMessage="Check the image list before trying again." />
        ) : (
          <ul aria-label="Selected images"
            className="max-h-[min(9rem,25dvh)] divide-y overflow-y-auto rounded-md border px-3 text-sm wrap-anywhere">
            {images.map(({ id, name }) => <li key={id} className="py-2">{name || id}</li>)}
          </ul>
        )}
      </MutationConfirmationDialog>
    );
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isPending || !projectId || !regionId) return;
    startTransition(async () => {
      setError(null);
      const result = await updateImageAction(
        { projectId, regionId },
        image.id,
        {
          name,
          visibility,
          minDisk,
          minRam,
          protected: isProtected,
          hidden: isHidden,
          tags: parseTags(tags),
        },
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(close);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!isPending}
      >
        <form className="space-y-5" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Edit image</DialogTitle>
            <DialogDescription>
              Update project-managed metadata. The uploaded image data remains immutable.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="edit-image-name">Name</Label>
              <Input
                id="edit-image-name"
                autoFocus
                maxLength={255}
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={isPending}
                required
              />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="edit-image-visibility">Visibility</Label>
              <Select
                value={visibility}
                onValueChange={(value) => setVisibility(value as ImageVisibility)}
                disabled={isPending}
              >
                <SelectTrigger id="edit-image-visibility"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(["private", "shared", "community", "public"] as const).map(
                    (value) => (
                      <SelectItem key={value} value={value} className="capitalize">
                        {value}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-image-disk">Minimum disk (GiB)</Label>
              <Input
                id="edit-image-disk"
                type="number"
                min={0}
                step={1}
                value={minDisk}
                onChange={(event) => setMinDisk(event.target.value)}
                disabled={isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-image-ram">Minimum memory (MiB)</Label>
              <Input
                id="edit-image-ram"
                type="number"
                min={0}
                step={1}
                value={minRam}
                onChange={(event) => setMinRam(event.target.value)}
                disabled={isPending}
              />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="edit-image-tags">Tags</Label>
              <Input
                id="edit-image-tags"
                value={tags}
                onChange={(event) => setTags(event.target.value)}
                disabled={isPending}
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={isProtected}
                onCheckedChange={(value) => setIsProtected(Boolean(value))}
                disabled={isPending}
              />
              Protect from deletion
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={isHidden}
                onCheckedChange={(value) => setIsHidden(Boolean(value))}
                disabled={isPending}
              />
              Hide from default image lists
            </label>
          </div>
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || isPending}>
              {isPending ? "Saving" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
