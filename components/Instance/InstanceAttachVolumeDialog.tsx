"use client";

import { useMemo, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { volumesQueryOptions } from "@/hooks/queries/useVolumes";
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
  const [volumeId, setVolumeId] = useState("");
  const [tag, setTag] = useState("");
  const [deleteOnTermination, setDeleteOnTermination] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const volumes = useQuery({
    ...volumesQueryOptions(regionId, projectId, "throw"),
    enabled: open && Boolean(regionId && projectId),
    retry: false,
    staleTime: 0,
  });
  const choices = useMemo(
    () =>
      (volumes.data ?? []).filter(
        (volume) => !volumeAttachIssue(volume, server),
      ),
    [server, volumes.data],
  );
  const selectedVolume = choices.find(({ id }) => id === volumeId);
  const canAttach = canAcceptVolumeAttachment(server);
  const tagIssue =
    selectedVolume && volumeAttachIssue(selectedVolume, server, tag);
  const ready =
    canAttach && !unconfirmed && volumes.isSuccess && !volumes.isFetching;

  const close = () => {
    if (pending) return;
    setVolumeId("");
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
        setError(result.message);
        return;
      }
      setVolumeId("");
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
              Connect an available Cinder volume to {server.name || server.id}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="instance-volume">Volume</Label>
            <Select
              value={selectedVolume?.id ?? ""}
              onValueChange={(id) => {
                setVolumeId(id);
                setError(null);
              }}
              disabled={pending || !ready}
            >
              <SelectTrigger id="instance-volume">
                <SelectValue
                  placeholder={
                    volumes.isLoading ? "Loading volumes" : "Choose a volume"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {choices.map((volume) => (
                  <SelectItem key={volume.id} value={volume.id}>
                    {volume.name || volume.id} · {volume.size} GiB ·{" "}
                    {volume.volume_type || "default type"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {volumes.isError ? (
              <MutationAlert>
                <p>Could not load available volumes.</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  disabled={pending}
                  loading={volumes.isFetching}
                  onClick={() => void volumes.refetch()}
                >
                  <RefreshCw /> Retry volume list
                </Button>
              </MutationAlert>
            ) : volumes.isSuccess && choices.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No attachable volumes are available in this project.
              </p>
            ) : null}
            {canAttach &&
            volumes.isSuccess &&
            volumeId &&
            !selectedVolume &&
            !error ? (
              <MutationAlert variant="warning">
                The selected volume is no longer attachable. Choose another
                volume.
              </MutationAlert>
            ) : null}
          </div>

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
