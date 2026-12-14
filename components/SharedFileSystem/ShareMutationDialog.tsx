"use client";

import { useMemo, useState, useTransition } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Pencil,
  Scaling,
  Trash2,
} from "lucide-react";

import { JsonEditor } from "@/components/JsonEditor";
import { MutationAlert } from "@/components/mutations/MutationAlert";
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
import { Textarea } from "@/components/ui/textarea";
import { useOperations } from "@/components/operations/OperationsProvider";
import {
  deleteShareAction,
  recycleShareAction,
  resizeShareAction,
  restoreShareAction,
  updateShareAction,
} from "@/lib/openstack/manila-actions";
import {
  formatManilaMetadata,
  parseManilaMetadata,
} from "@/lib/openstack/manila-metadata";
import type { MutationScope } from "@/lib/mutations";
import type { ManilaShare } from "@/types/openstack";

export type ShareMutationKind =
  | "edit"
  | "resize"
  | "recycle"
  | "restore"
  | "delete";

const actionCopy: Record<
  ShareMutationKind,
  { title: string; description: string }
> = {
  edit: {
    title: "Edit share",
    description: "Update display details, project visibility, and metadata.",
  },
  resize: {
    title: "Resize share",
    description:
      "Extend or shrink the share. Shrinking may be rejected when the backend cannot safely reclaim the requested capacity.",
  },
  recycle: {
    title: "Move to recycle bin",
    description:
      "The share can be restored until Manila starts deleting it. Moving it does not revoke existing mount access. Snapshots, backups, or replicas can block this action.",
  },
  restore: {
    title: "Restore share",
    description:
      "Return this share to the active list and stop its scheduled deletion.",
  },
  delete: {
    title: "Delete share",
    description:
      "Permanently delete the share and its data. Existing snapshots, replicas, or active dependencies can block deletion.",
  },
};

export function ShareMutationDialog({
  action,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
  share,
}: {
  action: ShareMutationKind;
  onCloseAutoFocus: (event: Event) => void;
  onComplete: (deleted: boolean) => Promise<void> | void;
  onOpenChange: () => void;
  scope: MutationScope;
  share: Pick<
    ManilaShare,
    "id" | "name" | "description" | "size" | "is_public" | "metadata"
  >;
}) {
  const { registerOperation } = useOperations();
  const [name, setName] = useState(share.name ?? "");
  const [description, setDescription] = useState(share.description ?? "");
  const [isPublic, setIsPublic] = useState(Boolean(share.is_public));
  const [metadataText, setMetadataText] = useState(() =>
    formatManilaMetadata(share.metadata),
  );
  const [size, setSize] = useState(String(share.size));
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const copy = actionCopy[action];
  const confirmationName = share.name || share.id;
  const metadata = useMemo(
    () => parseManilaMetadata(metadataText),
    [metadataText],
  );
  const invalid =
    (action === "edit" && (!name.trim() || !metadata.value)) ||
    (action === "resize" &&
      (!Number.isInteger(Number(size)) ||
        Number(size) < 1 ||
        Number(size) === share.size)) ||
    (action === "delete" && confirmation !== confirmationName);

  const resize = async () => {
    const receipt = await resizeShareAction(scope, share.id, { newSize: size });
    if (receipt.ok && receipt.scope.regionId) {
      registerOperation({
        kind: "share-resize",
        resourceId: share.id,
        ...receipt.data,
        name: confirmationName,
        requestId: receipt.requestId,
        scope: { projectId: receipt.scope.projectId, regionId: receipt.scope.regionId },
      });
    }
    return receipt;
  };

  const submit = () => {
    if (invalid || pending) return;
    startTransition(async () => {
      setError(null);
      const result =
        action === "edit"
          ? await updateShareAction(scope, share.id, {
              name,
              description,
              isPublic,
              metadata: metadata.value ?? {},
            })
          : action === "resize"
            ? await resize()
            : action === "recycle"
              ? await recycleShareAction(scope, share.id)
              : action === "restore"
                ? await restoreShareAction(scope, share.id)
                : await deleteShareAction(scope, share.id);

      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (result.status === "partial") {
        await onComplete(false);
        setError(
          result.issues?.map(({ message }) => message).join(" ") ??
            result.message,
        );
        return;
      }
      if (action === "delete" && result.scope.regionId) {
        registerOperation({
          kind: "share-delete",
          resourceId: share.id,
          name: confirmationName,
          requestId: result.requestId,
          scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
        });
      } else if ((action === "recycle" || action === "restore") && result.scope.regionId) {
        registerOperation({
          kind: "share-recycle-change",
          action,
          resourceId: share.id,
          name: confirmationName,
          requestId: result.requestId,
          scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
        });
      }
      await onComplete(action === "delete" || action === "recycle");
      startTransition(onOpenChange);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onOpenChange()}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {action === "edit" ? <Pencil className="size-5" /> : null}
            {action === "resize" ? <Scaling className="size-5" /> : null}
            {action === "recycle" ? <Archive className="size-5" /> : null}
            {action === "restore" ? <ArchiveRestore className="size-5" /> : null}
            {action === "delete" ? (
              <Trash2 className="size-5 text-destructive" />
            ) : null}
            {copy.title}
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>

        {action === "recycle" || action === "restore" ? (
          <p className="break-all text-sm font-medium">{confirmationName}</p>
        ) : null}

        {action === "edit" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="edit-share-name">Name</Label>
              <Input
                id="edit-share-name"
                value={name}
                maxLength={255}
                onChange={(event) => setName(event.target.value)}
                disabled={pending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-share-description">Description</Label>
              <Textarea
                id="edit-share-description"
                value={description}
                maxLength={255}
                onChange={(event) => setDescription(event.target.value)}
                disabled={pending}
              />
            </div>
            <label className="flex items-start gap-3 rounded-md border p-3">
              <Checkbox
                checked={isPublic}
                onCheckedChange={(checked) => setIsPublic(checked === true)}
                disabled={pending}
              />
              <span>
                <span className="block text-sm font-medium">
                  Public visibility
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Visibility does not grant mount access. Access rules remain
                  authoritative.
                </span>
              </span>
            </label>
            <div className="space-y-2">
              <div>
                <Label>Metadata</Label>
                <p className="text-xs text-muted-foreground">
                  String key-value pairs stored with this share. Saving replaces
                  the existing metadata set.
                </p>
              </div>
              <JsonEditor
                label="Share metadata JSON"
                value={metadataText}
                onChange={setMetadataText}
                errors={metadata.errors}
                height="220px"
              />
            </div>
          </div>
        ) : null}

        {action === "resize" ? (
          <div className="space-y-1.5">
            <Label htmlFor="share-new-size">New capacity (GiB)</Label>
            <Input
              id="share-new-size"
              type="number"
              min={1}
              step={1}
              value={size}
              onChange={(event) => setSize(event.target.value)}
              disabled={pending}
            />
            <p className="text-xs text-muted-foreground">
              Current capacity: {share.size} GiB.
            </p>
          </div>
        ) : null}

        {action === "delete" ? (
          <div className="space-y-4">
            <div className="flex gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
              <span>
                This operation cannot be undone. Type{" "}
                <strong>{confirmationName}</strong> to confirm.
              </span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="delete-share-confirmation">Share name</Label>
              <Input
                id="delete-share-confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                disabled={pending}
              />
            </div>
          </div>
        ) : null}

        {error ? <MutationAlert>{error}</MutationAlert> : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onOpenChange}
            disabled={pending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={action === "delete" ? "destructive" : "default"}
            onClick={submit}
            disabled={invalid}
            loading={pending}
          >
            {copy.title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
