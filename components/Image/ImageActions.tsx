"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { File as FileIcon, ImageUp, Plus, Upload, X } from "lucide-react";
import bytes from "bytes";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ResourceLink } from "@/components/resources/ResourceLink";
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
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { CreateImageInput } from "@/lib/openstack/glance-actions";
import { openstackRequestId } from "@/lib/openstack/request-id";
import { IMAGE_LIST_ID, resourceDetailHref } from "@/lib/resource-detail-paths";
import type { DiskFormat, ImageVisibility } from "@/types/openstack";

interface ImageActionsProps {
  initiallyOpen?: boolean;
  projectId?: string;
  regionId?: string;
}

type UploadTarget =
  | { ok: true; id: string; name: string | null; url: string; token: string }
  | { ok: false; error: string };

type UploadPhase =
  { kind: "preparing" } | { kind: "sending"; startedAt: number };

const unconfirmedUpload =
  "Could not confirm the upload. Check the image status before retrying.";

const DISK_FORMATS: DiskFormat[] = [
  "qcow2",
  "raw",
  "iso",
  "vmdk",
  "vhd",
  "vhdx",
  "vdi",
  "ami",
  "ari",
  "aki",
  "ploop",
];
const VISIBILITIES: ImageVisibility[] = [
  "private",
  "shared",
  "community",
  "public",
];

function tagsFromText(value: string) {
  return Array.from(
    new Set(
      value
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
}

function uploadError(status: number) {
  switch (status) {
    case 401:
      return "Your cloud session expired. Sign in and try again.";
    case 403:
      return "Glance did not allow this upload in the active project.";
    case 404:
      return "This image is no longer available.";
    case 409:
      return "This image can no longer receive data. Check its current status.";
    case 413:
      return "The file exceeds the image size limit or the available image storage quota.";
    default:
      return unconfirmedUpload;
  }
}

function UploadElapsedTime({ startedAt }: { startedAt: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(Math.floor((performance.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remaining = seconds % 60;
  const clock = [minutes, remaining]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return (
    <span
      role="timer"
      aria-label="Upload elapsed time"
      className="text-xs tabular-nums text-muted-foreground"
    >
      Elapsed {hours ? `${hours}:${clock}` : clock}
    </span>
  );
}

export function ImageActions({
  initiallyOpen = false,
  projectId,
  regionId,
}: ImageActionsProps) {
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById(IMAGE_LIST_ID),
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const activeUpload = useRef<AbortController | null>(null);
  useEffect(() => () => activeUpload.current?.abort(), []);
  const [open, setOpen] = useState(initiallyOpen);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [imageRecord, setImageRecord] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [diskFormat, setDiskFormat] = useState<DiskFormat>("qcow2");
  const [visibility, setVisibility] = useState<ImageVisibility>("private");
  const [minDisk, setMinDisk] = useState("0");
  const [minRam, setMinRam] = useState("0");
  const [tags, setTags] = useState("");
  const [isProtected, setIsProtected] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<UploadPhase | null>(null);
  const isPending = phase !== null;
  const metadataLocked = isPending || imageRecord !== null;

  const reset = () => {
    setName("");
    setFile(null);
    setImageRecord(null);
    setDiskFormat("qcow2");
    setVisibility("private");
    setMinDisk("0");
    setMinRam("0");
    setTags("");
    setIsProtected(false);
    setIsHidden(false);
    setError(null);
    setPhase(null);
  };

  const setDialogOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) clearCreateActionIntent();
    if (nextOpen) reset();
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (activeUpload.current || !projectId || !regionId || !file?.size) return;

    const controller = new AbortController();
    activeUpload.current = controller;
    const scope = { projectId, regionId };
    setPhase({ kind: "preparing" });
    setError(null);
    let target = imageRecord;
    try {
      const request = target
        ? { mode: "retry", scope, imageId: target.id }
        : {
            mode: "create",
            scope,
            metadata: {
              name,
              diskFormat,
              containerFormat: "bare",
              visibility,
              minDisk,
              minRam,
              protected: isProtected,
              hidden: isHidden,
              tags: tagsFromText(tags),
            } satisfies CreateImageInput,
          };
      const response = await fetch("/api/images/upload-target", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        mode: "same-origin",
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      const prepared = (await response.json()) as UploadTarget;
      if (!prepared.ok) {
        setError(prepared.error);
        return;
      }
      if (!response.ok) throw new Error("Upload target was not confirmed");

      target = { id: prepared.id, name: prepared.name || name.trim() };
      setImageRecord(target);
      setPhase({ kind: "sending", startedAt: performance.now() });
      // Fetch refuses redirects; XHR can forward custom auth headers to a new origin.
      const uploaded = await fetch(prepared.url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Auth-Token": prepared.token,
        },
        body: file,
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      if (uploaded.status !== 204) {
        await uploaded.body?.cancel().catch(() => undefined);
        setError(uploadError(uploaded.status));
        return;
      }
      registerOperation({
        kind: "glance-image-upload",
        resourceId: target.id,
        name: target.name,
        scope,
        requestId: openstackRequestId(uploaded),
      });
      setDialogOpen(false);
    } catch {
      setError(
        target
          ? unconfirmedUpload
          : "Could not confirm image creation. Check the image list before retrying.",
      );
    } finally {
      activeUpload.current = null;
      setPhase(null);
      if (target) {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "images"],
        });
      }
    }
  };

  const phaseStatus =
    phase?.kind === "preparing"
      ? "Preparing upload"
      : phase?.kind === "sending"
        ? "Uploading to Glance"
        : null;

  return (
    <>
      <Button
        disabled={!projectId || !regionId}
        aria-haspopup="dialog"
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          setDialogOpen(true);
        }}
        size="lg"
      >
        <Plus className="size-4" />
        Upload image
      </Button>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => !isPending && setDialogOpen(nextOpen)}
      >
        <DialogContent
          className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden p-0 sm:max-w-2xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!isPending}
        >
          <form className="flex min-h-0 flex-col" onSubmit={handleSubmit}>
            <DialogHeader className="shrink-0 border-b py-4 pr-12 pl-6 text-left">
              <DialogTitle className="flex items-center gap-2">
                <ImageUp className="size-5" />
                Upload image
              </DialogTitle>
              <DialogDescription className="sr-only">
                Disk image and metadata for the active project.
              </DialogDescription>
            </DialogHeader>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="image-name">Name</Label>
                  <Input
                    id="image-name"
                    autoFocus
                    maxLength={255}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={metadataLocked}
                    required
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor="image-file">Image file</Label>
                    <input
                      ref={fileInput}
                      id="image-file"
                      type="file"
                      hidden
                      onChange={(event) => {
                        const selected = event.currentTarget.files?.[0];
                        if (selected) {
                          setFile(selected);
                          setError(
                            selected.size > 0
                              ? null
                              : "Choose a non-empty image file.",
                          );
                        }
                        event.currentTarget.value = "";
                      }}
                      disabled={isPending}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => fileInput.current?.click()}
                      disabled={isPending}
                    >
                      <Upload className="size-4" />
                      {file ? "Replace file" : "Choose file"}
                    </Button>
                  </div>
                  {file ? (
                    <div className="flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-sm">
                      <FileIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="[overflow-wrap:anywhere]">{file.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {bytes(file.size, { unitSeparator: " " })}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Remove selected image file"
                        disabled={isPending}
                        onClick={() => {
                          setFile(null);
                          setError(null);
                        }}
                      >
                        <X className="size-4" />
                      </Button>
                    </div>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="image-format">Disk format</Label>
                  <Select
                    value={diskFormat}
                    onValueChange={(value) =>
                      setDiskFormat(value as DiskFormat)
                    }
                    disabled={metadataLocked}
                  >
                    <SelectTrigger id="image-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DISK_FORMATS.map((format) => (
                        <SelectItem key={format} value={format}>
                          {format.toUpperCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="image-visibility">Visibility</Label>
                  <Select
                    value={visibility}
                    onValueChange={(value) =>
                      setVisibility(value as ImageVisibility)
                    }
                    disabled={metadataLocked}
                  >
                    <SelectTrigger id="image-visibility">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VISIBILITIES.map((value) => (
                        <SelectItem
                          key={value}
                          value={value}
                          className="capitalize"
                        >
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="image-min-disk">Minimum disk (GiB)</Label>
                  <Input
                    id="image-min-disk"
                    type="number"
                    min={0}
                    step={1}
                    value={minDisk}
                    onChange={(event) => setMinDisk(event.target.value)}
                    disabled={metadataLocked}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="image-min-ram">Minimum memory (MiB)</Label>
                  <Input
                    id="image-min-ram"
                    type="number"
                    min={0}
                    step={1}
                    value={minRam}
                    onChange={(event) => setMinRam(event.target.value)}
                    disabled={metadataLocked}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="image-tags">Tags</Label>
                  <Input
                    id="image-tags"
                    value={tags}
                    onChange={(event) => setTags(event.target.value)}
                    placeholder="linux, production"
                    disabled={metadataLocked}
                  />
                  <p className="text-xs text-muted-foreground">
                    Separate tags with commas.
                  </p>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={isProtected}
                    onCheckedChange={(value) => setIsProtected(Boolean(value))}
                    disabled={metadataLocked}
                  />
                  Protect from deletion
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={isHidden}
                    onCheckedChange={(value) => setIsHidden(Boolean(value))}
                    disabled={metadataLocked}
                  />
                  Hide from default image lists
                </label>
              </div>
            </div>

            <div className="shrink-0 space-y-3 border-t px-6 py-4">
              {phaseStatus ? (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <ProgressStatusBadge label={phaseStatus} />
                  {phase?.kind === "sending" ? (
                    <UploadElapsedTime startedAt={phase.startedAt} />
                  ) : null}
                </div>
              ) : null}
              {error ? (
                <MutationAlert>
                  {error}
                  {imageRecord ? (
                    <ResourceLink
                      className="ml-2"
                      href={resourceDetailHref("image", imageRecord.id)}
                    >
                      View image
                    </ResourceLink>
                  ) : null}
                </MutationAlert>
              ) : null}

              <DialogFooter className="flex-row justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    phase?.kind === "sending"
                      ? activeUpload.current?.abort()
                      : setDialogOpen(false)
                  }
                  disabled={phase?.kind === "preparing"}
                >
                  {phase?.kind === "sending" ? "Stop upload" : "Cancel"}
                </Button>
                <Button
                  type="submit"
                  disabled={!name.trim() || !file?.size}
                  loading={isPending}
                >
                  <Upload className="size-4" />
                  {phase?.kind === "sending"
                    ? "Uploading"
                    : phase?.kind === "preparing"
                      ? "Preparing"
                      : imageRecord
                        ? "Retry upload"
                        : "Upload image"}
                </Button>
              </DialogFooter>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
