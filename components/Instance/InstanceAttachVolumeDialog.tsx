"use client";

import { useState, useTransition } from "react";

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
import { AttachmentResourcePicker } from "@/components/Volume/AttachmentResourcePicker";
import { useAttachmentVolumeChoices } from "@/hooks/queries/useAttachmentChoicePages";
import { useSubmitVolumeAttach } from "@/hooks/useSubmitVolumeAttach";
import {
  canAcceptVolumeAttachment,
  volumeAttachIssue,
} from "@/lib/openstack/volume-attach-eligibility";
import type { Server } from "@/types/openstack";

interface InstanceAttachVolumeDialogProps {
  onCloseAutoFocus: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projectId?: string;
  regionId?: string;
  server: Server;
}

export function InstanceAttachVolumeDialog({
  onCloseAutoFocus,
  onOpenChange,
  open,
  projectId,
  regionId,
  server,
}: InstanceAttachVolumeDialogProps) {
  const attachVolume = useSubmitVolumeAttach();
  const [tag, setTag] = useState("");
  const [deleteOnTermination, setDeleteOnTermination] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const volumes = useAttachmentVolumeChoices({
    scope: { regionId, projectId },
    enabled: open,
    isEligible: (volume) => !volumeAttachIssue(volume, server),
  });
  const selectedVolume = volumes.selected;
  const canAttach = canAcceptVolumeAttachment(server);
  const tagIssue =
    selectedVolume && volumeAttachIssue(selectedVolume, server, tag);
  const ready = canAttach && !unconfirmed && volumes.ready;

  const close = () => {
    if (pending) return;
    volumes.reset();
    setTag("");
    setDeleteOnTermination(false);
    setError(null);
    setUnconfirmed(false);
    onOpenChange(false);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      pending ||
      !projectId ||
      !regionId ||
      !ready ||
      !selectedVolume ||
      tagIssue
    )
      return;

    startTransition(async () => {
      setError(null);
      const result = await attachVolume(
        { projectId, regionId },
        selectedVolume,
        {
          serverId: server.id,
          deleteOnTermination,
          tag: tag || undefined,
        },
      );
      if (result.status !== "accepted") {
        setUnconfirmed(result.status === "unconfirmed");
        if (result.status === "rejected" && result.code === "conflict")
          volumes.clearSelection();
        setError(result.message);
        return;
      }
      volumes.reset();
      setTag("");
      setDeleteOnTermination(false);
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Attach volume</DialogTitle>
            <DialogDescription>
              Connect a volume to {server.name || server.id}.
            </DialogDescription>
          </DialogHeader>

          <AttachmentResourcePicker
            id="instance-volume"
            kind="volume"
            pages={volumes}
            disabled={pending || unconfirmed || !canAttach}
            onSelect={() => setError(null)}
            optionLabel={(volume) =>
              `${volume.name || "Unnamed volume"} · ${volume.size} GiB · ${volume.volume_type || "default type"}`
            }
          />

          <div className="space-y-1.5">
            <Label htmlFor="instance-volume-tag">Device tag</Label>
            <Input
              id="instance-volume-tag"
              maxLength={60}
              value={tag}
              onChange={(event) => setTag(event.target.value)}
              placeholder="Optional"
              disabled={pending || unconfirmed}
            />
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3">
            <Checkbox
              checked={deleteOnTermination}
              onCheckedChange={(value) =>
                setDeleteOnTermination(value === true)
              }
              disabled={pending || unconfirmed}
            />
            <span>
              <span className="block text-sm font-medium">
                Delete with instance
              </span>
              <span className="block text-xs text-muted-foreground">
                Permanently delete this volume when the instance is deleted.
              </span>
            </span>
          </label>

          {!canAttach ? (
            <MutationAlert variant="warning">
              This instance can no longer accept volume attachments.
            </MutationAlert>
          ) : null}
          {error || tagIssue ? (
            <MutationAlert>{error || tagIssue}</MutationAlert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={pending}
            >
              {unconfirmed ? "Close" : "Cancel"}
            </Button>
            <Button
              type="submit"
              disabled={!ready || !selectedVolume || Boolean(tagIssue)}
              loading={pending}
            >
              {pending ? "Attaching" : "Attach volume"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
