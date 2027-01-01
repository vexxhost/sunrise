"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { serversQueryOptions } from "@/hooks/queries/useServers";
import { volumeTypesQueryOptions } from "@/hooks/queries/useVolumes";
import { useRegisterStorageSnapshot } from "@/hooks/useRegisterStorageSnapshot";
import { useRegisterVolumeAttachment } from "@/hooks/useRegisterVolumeAttachment";
import { useSubmitVolumeAttach } from "@/hooks/useSubmitVolumeAttach";
import {
  projectQuotaQueryOptions,
  quotaQueryUnavailableMessage,
} from "@/hooks/queries/useQuotas";
import {
  createSnapshotAction,
  detachVolumeAction,
  updateVolumeAction,
} from "@/lib/openstack/cinder-actions";
import {
  cinderBackupQuotaImpacts,
  cinderSnapshotQuotaImpacts,
  cinderVolumeExtendQuotaImpacts,
  quotaImpactIssues,
} from "@/lib/openstack/quota-impact";
import { couldBeUnconfirmedOpenStackWrite, normalizeMutationProjectId } from "@/lib/mutations";
import { createCinderBackup } from "@/lib/openstack/cinder-backup-create-actions";
import { listCinderBackupPage } from "@/lib/openstack/cinder-backup-read-actions";
import { extendCinderVolume } from "@/lib/openstack/cinder-volume-extend-actions";
import { setCinderVolumeBootable } from "@/lib/openstack/cinder-volume-bootable-actions";
import { retypeCinderVolume } from "@/lib/openstack/cinder-volume-retype-actions";
import { cinderRetypePublicType, cinderRetypeTypeId } from "@/lib/openstack/cinder-volume-retype-receipt";
import {
  cinderVolumeSize,
  getCinderAttachedVolumeExtendTarget,
  MAX_CINDER_VOLUME_SIZE_GIB,
} from "@/lib/openstack/cinder-volume-extend-receipt";
import { canExtendVolume, isAvailableDetachedVolume, volumeBootableFlag } from "@/lib/openstack/storage-lifecycle";
import { reviewVolumeAttachment, sameReviewedVolumeAttachment } from "@/lib/openstack/reviewed-volume-attachment";
import { volumeAttachIssue } from "@/lib/openstack/volume-attach-eligibility";
import { volumeBackupsHref } from "@/lib/resource-detail-paths";
import type { Server, Volume } from "@/types/openstack";
import { CinderDeleteDialog } from "./CinderDeleteDialog";

export type VolumeMutationKind =
  "attach" | "backup" | "bootable" | "delete" | "detach" | "edit" | "extend" | "retype" | "snapshot";

interface VolumeMutationDialogProps {
  action: VolumeMutationKind | null;
  allowAttachedExtension?: boolean;
  onCloseAutoFocus: (event: Event, deletionAccepted?: boolean) => void;
  onComplete: () => Promise<void> | void;
  onDeleteSuccess?: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  regionId?: string;
  volumes: (Pick<Volume, "id" | "name" | "description" | "size" | "status" | "volume_type" | "volume_type_id"> & {
    attachments: Pick<Volume["attachments"][number], "attachment_id" | "server_id" | "device">[];
    bootable?: string | boolean | null;
    multiattach?: boolean | null;
    group_id?: string | null;
    consistencygroup_id?: string | null;
  })[];
}

function serverLabel(server: Server) {
  return `${server.name || server.id} · ${server.status}`;
}

export function VolumeMutationDialog({
  action,
  allowAttachedExtension = false,
  onCloseAutoFocus,
  onComplete,
  onDeleteSuccess,
  onOpenChange,
  projectId,
  regionId,
  volumes,
}: VolumeMutationDialogProps) {
  const queryClient = useQueryClient();
  const { messages, registerOperation } = useOperations();
  const registerSnapshot = useRegisterStorageSnapshot();
  const registerAttachment = useRegisterVolumeAttachment();
  const attachVolume = useSubmitVolumeAttach();
  const volume = volumes[0];
  const isCopy = action === "snapshot" || action === "backup";
  const attachments = (volume?.attachments ?? []).filter(({ server_id }) => server_id);
  const servers = useQuery({
    ...serversQueryOptions(regionId, projectId),
    enabled: action === "attach" && Boolean(regionId && projectId),
    retry: false,
    staleTime: 0,
  });
  const attachableServers = useMemo(
    () => {
      if (action !== "attach" || !volume || !projectId) return [];
      const owner = normalizeMutationProjectId(projectId);
      return (servers.data ?? []).filter((server) =>
        normalizeMutationProjectId(server.tenant_id) === owner &&
        !volumeAttachIssue(volume, server),
      );
    },
    [action, projectId, servers.data, volume],
  );
  const [name, setName] = useState(
    action === "backup" ? `${(volume?.name?.trim() || "volume").slice(0, 248)}-backup`
      : action === "snapshot" ? `${volume?.name || "volume"}-snapshot` : volume?.name || "",
  );
  const [description, setDescription] = useState(
    isCopy ? "" : volume?.description || "",
  );
  const [serverId, setServerId] = useState("");
  const [reviewedAttachments] = useState(() => {
    if (action !== "detach" || !volume) return [];
    const choices = attachments.flatMap((attachment) => reviewVolumeAttachment(volume.id, attachment) ?? []);
    return choices.filter((choice) => choices.filter(
      (other) => other.attachmentId === choice.attachmentId || other.serverId === choice.serverId,
    ).length === 1);
  });
  const [attachmentId, setAttachmentId] = useState(reviewedAttachments[0]?.attachmentId ?? "");
  const reviewedDetach = reviewedAttachments.find((attachment) => attachment.attachmentId === attachmentId);
  const currentDetach = volume && attachments.find((attachment) => attachment.attachment_id === attachmentId);
  const detachValid = Boolean(reviewedDetach && volume?.status === "in-use" && currentDetach &&
    sameReviewedVolumeAttachment(reviewedDetach, reviewVolumeAttachment(volume.id, currentDetach)));
  const [unconfirmedDetach, setUnconfirmedDetach] = useState(false);
  const [detachReviewStale, setDetachReviewStale] = useState(false);
  const [deleteOnTermination, setDeleteOnTermination] = useState(false);
  const [tag, setTag] = useState("");
  const [unconfirmedAttach, setUnconfirmedAttach] = useState(false);
  const selectedServer = attachableServers.find(({ id }) => id === serverId);
  const attachIssue = volume && selectedServer && volumeAttachIssue(volume, selectedServer, tag);
  const attachReady = servers.isSuccess && !servers.isFetching && !unconfirmedAttach;
  const canSubmitAttach = attachReady && Boolean(selectedServer) && !attachIssue;
  const [size, setSize] = useState("");
  const [extensionReview] = useState(() => ({
    size: volume?.size ?? 0,
    attachment: action === "extend" && allowAttachedExtension && volume
      ? getCinderAttachedVolumeExtendTarget(volume) : undefined,
  }));
  const [originalBootable] = useState(() => volumeBootableFlag(volume?.bootable));
  const [previousTypeId] = useState(() => cinderRetypeTypeId.safeParse(volume?.volume_type_id).data);
  const [targetTypeId, setTargetTypeId] = useState("");
  const targetTypeField = useId();
  const volumeTypes = useQuery({
    ...volumeTypesQueryOptions(regionId, projectId, "throw"),
    enabled: action === "retype" && Boolean(regionId && projectId),
    retry: false,
  });
  const retypeChoices = useMemo(() => action !== "retype" ? [] : (volumeTypes.data ?? []).flatMap((raw) => {
    const type = cinderRetypePublicType.safeParse(raw).data;
    return type && type.id !== previousTypeId && type.multiattach === volume?.multiattach ? [type] : [];
  }), [action, previousTypeId, volume?.multiattach, volumeTypes.data]);
  const sizeId = useId();
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedBackup, setUnconfirmedBackup] = useState<string | null>(null);
  const [backupMode, setBackupMode] = useState<"full" | "incremental">("full");
  const backupModeId = useId();
  const [isPending, startTransition] = useTransition();
  const backupParents = useQuery({
    queryKey: [regionId, projectId, "volume-backups", volume?.id, "available", null, null],
    queryFn: () => listCinderBackupPage({ regionId, projectId }, null, volume!.id, "available"),
    enabled: action === "backup" && Boolean(regionId && projectId && volume),
    retry: false,
  });
  const canCreateIncremental = !backupParents.isError && !backupParents.isFetching &&
    backupParents.data?.ok === true && backupParents.data.data.backups.length > 0;
  const quota = useQuery({
    ...projectQuotaQueryOptions(regionId, projectId, "storage"),
    enabled: (isCopy || action === "extend") && Boolean(regionId && projectId),
  });
  const quotaMetrics =
    quota.data?.status === "available" ? quota.data.metrics : [];
  const newSize = cinderVolumeSize.safeParse(Number(size)).data;
  const reviewedAttachment = extensionReview.attachment;
  const currentAttachment = action === "extend" && allowAttachedExtension && volume
    ? getCinderAttachedVolumeExtendTarget(volume) : undefined;
  const extensionSourceValid = volume && volume.size === extensionReview.size &&
    (reviewedAttachment ? currentAttachment?.serverId === reviewedAttachment.serverId &&
      currentAttachment.attachmentId === reviewedAttachment.attachmentId : canExtendVolume(volume));
  const extensionValid = extensionSourceValid && newSize !== undefined && newSize > extensionReview.size;
  const quotaImpacts = action === "extend"
    ? cinderVolumeExtendQuotaImpacts(quotaMetrics, extensionReview.size, newSize ?? 0, volume?.volume_type)
    : action === "backup" ? cinderBackupQuotaImpacts(quotaMetrics, extensionReview.size)
      : cinderSnapshotQuotaImpacts(quotaMetrics, volume?.volume_type);
  const quotaIssues = quotaImpactIssues(quotaImpacts);
  const quotaUnavailableMessage = quotaQueryUnavailableMessage(
    quota,
    "Block Storage quotas are unavailable. Cinder will validate the request when it is submitted.",
  );

  if (!action || !volume) return null;

  const close = () => {
    setError(null);
    onOpenChange(false);
  };

  const run = (
    callback: () => Promise<{ ok: boolean; error?: { message: string } }>,
  ) => {
    if (isPending) return;
    if (!projectId || !regionId) {
      setError("Select a project and region before changing volumes.");
      return;
    }

    startTransition(async () => {
      setError(null);
      const result = await callback();
      if (!result.ok) {
        setError(
          result.error?.message ?? "The operation could not be completed.",
        );
        return;
      }
      await onComplete();
      startTransition(close);
      if (action === "snapshot" || action === "extend") {
        void queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "project-quotas", "storage"],
        });
      }
    });
  };

  if (action === "delete") {
    return (
      <CinderDeleteDialog
        kind="volume"
        resources={volumes}
        projectId={projectId}
        regionId={regionId}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={onOpenChange}
        onComplete={onComplete}
        onDeleteSuccess={onDeleteSuccess}
      />
    );
  }

  const title = {
    attach: "Attach volume",
    backup: "Create backup",
    bootable: "Change bootable status",
    detach: "Detach volume",
    edit: "Edit volume",
    extend: "Extend volume",
    retype: "Change volume type",
    snapshot: "Create snapshot",
  }[action];
  const submitLabel = {
    attach: "Attach",
    backup: "Create backup",
    bootable: originalBootable ? "Mark not bootable" : "Mark bootable",
    detach: "Detach",
    edit: "Save changes",
    extend: "Extend volume",
    retype: "Request type change",
    snapshot: "Create snapshot",
  }[action];
  const bootableValid = originalBootable !== null && isAvailableDetachedVolume(volume);
  const retypeSourceValid = previousTypeId !== undefined &&
    cinderRetypeTypeId.safeParse(volume.volume_type_id).data === previousTypeId &&
    isAvailableDetachedVolume(volume) && !volume.group_id && !volume.consistencygroup_id;
  const retypeValid = retypeSourceValid && !volumeTypes.isError &&
    retypeChoices.some(({ id }) => id === targetTypeId);
  const backupValid = volume.size === extensionReview.size && isAvailableDetachedVolume(volume) &&
    !messages.some((entry) => entry.kind === "volume-backup-create" && entry.sourceId === volume.id && entry.state === "pending");

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const scope = { projectId: projectId!, regionId: regionId! };

    if (action === "edit") {
      run(() => updateVolumeAction(scope, volume.id, { name, description }));
    } else if (action === "bootable") {
      if (!bootableValid) return;
      run(() => setCinderVolumeBootable(scope, { id: volume.id, bootable: !originalBootable }));
    } else if (action === "retype") {
      if (!retypeValid) return;
      run(async () => {
        const result = await retypeCinderVolume(scope, { id: volume.id, previousTypeId, targetTypeId });
        if (result.ok) {
          const { id, name, previousTypeId, targetTypeId } = result.data;
          registerOperation({
            kind: "volume-retype", resourceId: id, name, previousTypeId, targetTypeId,
            scope: { projectId: result.scope.projectId, regionId: result.scope.regionId ?? scope.regionId },
            requestId: result.requestId,
          });
        }
        return result;
      });
    } else if (action === "extend") {
      if (!extensionValid || quotaIssues.length > 0) return;
      run(async () => {
        const result = await extendCinderVolume(scope, {
          id: volume.id, previousSize: extensionReview.size, size: newSize, attachment: reviewedAttachment,
        });
        if (result.ok) {
          const { id, name, previousSize, size, attachment } = result.data;
          registerOperation({
            kind: "volume-extend", resourceId: id, name, previousSize, size, attachment,
            scope: { projectId: result.scope.projectId, regionId: result.scope.regionId ?? scope.regionId },
            requestId: result.requestId,
          });
        }
        return result;
      });
    } else if (action === "snapshot") {
      run(async () => {
        const result = await createSnapshotAction(scope, {
          volumeId: volume.id,
          name,
          description: description || undefined,
        });
        registerSnapshot("volume-snapshot-create", volume.id, result, name);
        return result;
      });
    } else if (action === "backup") {
      if (!backupValid || unconfirmedBackup || quotaIssues.length || (backupMode === "incremental" && !canCreateIncremental)) return;
      run(async () => {
        const unknownResult = () => {
          setUnconfirmedBackup(name.trim());
          return { ok: false, error: { message: "Could not confirm submission. Check Backups before trying again." } };
        };
        const result = await createCinderBackup(scope, {
          volumeId: volume.id, size: extensionReview.size, name, description, mode: backupMode,
        }).catch(() => null);
        if (!result || (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))) return unknownResult();
        if (!result.ok) return result;
        if (!result.scope.regionId) return unknownResult();
        registerOperation({
          kind: "volume-backup-create", resourceId: result.data.id, sourceId: result.data.volumeId,
          name: result.data.name, requestId: result.requestId, incremental: result.data.incremental,
          scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
        });
        const prefix = [regionId, projectId];
        for (const key of [["volume-backups"], ["project-quotas", "storage"]])
          void queryClient.invalidateQueries({ queryKey: [...prefix, ...key] });
        return result;
      });
    } else if (action === "attach") {
      if (!canSubmitAttach || !selectedServer) return;
      run(async () => {
        const result = await attachVolume(scope, volume, {
          serverId: selectedServer.id,
          deleteOnTermination,
          tag: tag || undefined,
        });
        if (result.status !== "accepted") {
          setUnconfirmedAttach(result.status === "unconfirmed");
          return { ok: false, error: { message: result.message } };
        }
        return { ok: true };
      });
    } else {
      if (!detachValid || !reviewedDetach || unconfirmedDetach || detachReviewStale) return;
      run(async () => {
        const result = await detachVolumeAction(scope, reviewedDetach).catch(() => undefined);
        if (!result || (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))) {
          setUnconfirmedDetach(true);
          return {
            ok: false,
            error: { message: "Detachment could not be confirmed. Close this dialog and check the volume's attachments before trying again." },
          };
        }
        if (!result.ok && result.error.code === "conflict" && result.error.requestAttempted === false) {
          setDetachReviewStale(true);
        }
        registerAttachment("detach", volume, reviewedDetach.serverId, result);
        return result;
      });
    }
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
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {action === "attach" &&
                "Connect this block device to a project instance."}
              {action === "detach" &&
                "The instance will lose access to this block device. Unmount filesystems before detaching to avoid data loss."}
              {action === "edit" && "Change the display name and description."}
              {action === "bootable" && (originalBootable
                ? "This removes the volume from boot volume choices. Volume data is unchanged."
                : "This marks the volume as a boot source. It does not install an operating system or check whether the disk can boot.")}
              {action === "extend" && (reviewedAttachment
                ? "The volume will stay attached. Check the new capacity in the guest before growing any partition or filesystem. This size increase cannot be undone."
                : "Increase the capacity of this detached volume. This cannot be undone by shrinking the volume.")}
              {action === "retype" && "Cinder will apply the new type only if it can do so without migrating the volume."}
              {action === "snapshot" &&
                "Capture a point-in-time copy of this volume."}
              {action === "backup" && "Back up this detached volume."}
            </DialogDescription>
          </DialogHeader>

          {action === "bootable" ? (
            <p className="text-sm font-medium wrap-anywhere">{volume.name || "Unnamed volume"}</p>
          ) : null}

          {action === "retype" ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground wrap-anywhere">Current type: {volume.volume_type || "Not reported"}</p>
              {volumeTypes.isError ? (
                <>
                  <MutationAlert>Could not load volume types.</MutationAlert>
                  <Button type="button" variant="outline" loading={volumeTypes.isFetching} onClick={() => void volumeTypes.refetch()}>Retry</Button>
                </>
              ) : (
                <>
                  <Label htmlFor={targetTypeField}>New type</Label>
                  <Select value={targetTypeId} onValueChange={setTargetTypeId} disabled={isPending || !retypeChoices.length}>
                    <SelectTrigger id={targetTypeField} className="w-full min-w-0">
                      <SelectValue placeholder={volumeTypes.isLoading ? "Loading volume types" : "Choose a volume type"} />
                    </SelectTrigger>
                    <SelectContent>
                      {retypeChoices.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {!volumeTypes.isLoading && !retypeChoices.length ? (
                    <p className="text-sm text-muted-foreground">No other public volume types match this volume&apos;s multiattach capability.</p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {(action === "edit" || isCopy) && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="volume-mutation-name">
                  {action === "snapshot" ? "Snapshot name" : action === "backup" ? "Backup name" : "Name"}
                </Label>
                <Input
                  id="volume-mutation-name"
                  autoFocus
                  maxLength={255}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={isPending}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="volume-mutation-description">Description</Label>
                <Textarea
                  id="volume-mutation-description"
                  maxLength={255}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  disabled={isPending}
                />
              </div>
            </>
          )}

          {action === "backup" ? (
            <>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Source: {volume.name || "Unnamed volume"} ({extensionReview.size} GiB)
              </p>
              <div className="space-y-2">
                <p id={backupModeId} className="text-sm font-medium">Backup mode</p>
                <RadioGroup aria-labelledby={backupModeId} aria-describedby={`${backupModeId}-context`}
                  value={backupMode} onValueChange={(value) => setBackupMode(value === "incremental" ? "incremental" : "full")}
                  className="flex flex-wrap gap-4" disabled={isPending || unconfirmedBackup !== null}>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value="full" id={`${backupModeId}-full`} />
                    <Label htmlFor={`${backupModeId}-full`}>Full</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value="incremental" id={`${backupModeId}-incremental`} disabled={!canCreateIncremental} />
                    <Label htmlFor={`${backupModeId}-incremental`}>Incremental</Label>
                  </div>
                </RadioGroup>
                <p id={`${backupModeId}-context`} className="text-xs text-muted-foreground">
                  {backupParents.isFetching ? "Checking for available backups…" : backupParents.data?.ok
                    ? (canCreateIncremental ? "Cinder chooses the parent for an incremental backup." : "Incremental requires an available backup of this volume.")
                    : "Could not check for an available backup. Full backup is still available."}
                </p>
              </div>
            </>
          ) : null}

          {isCopy ? (
            <QuotaImpactPreview
              impacts={quotaImpacts}
              loading={quota.isLoading}
              unavailableMessage={quotaUnavailableMessage}
              description={action === "snapshot"
                ? "Snapshot count quotas are projected. Cinder validates storage quota because operators can configure snapshots not to consume gigabyte quota."
                : "Both modes reserve the full volume size against backup quota."}
            />
          ) : null}

          {action === "extend" ? (
            <>
              <p className="text-sm text-muted-foreground">Current size: {extensionReview.size} GiB</p>
              {!extensionSourceValid ? (
                <MutationAlert>The volume size or attachment changed. Close this dialog and review the volume before extending it.</MutationAlert>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor={sizeId}>New size (GiB)</Label>
                <Input
                  id={sizeId}
                  type="number"
                  inputMode="numeric"
                  min={extensionReview.size + 1}
                  max={MAX_CINDER_VOLUME_SIZE_GIB}
                  step={1}
                  value={size}
                  onChange={(event) => setSize(event.target.value)}
                  disabled={isPending}
                  required
                  autoFocus
                />
              </div>
              <QuotaImpactPreview
                impacts={quotaImpacts}
                loading={quota.isLoading}
                unavailableMessage={quotaUnavailableMessage}
                description="Only the increase counts toward storage quota. The full size must fit the per-volume limit."
              />
            </>
          ) : null}

          {action === "attach" && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="volume-server">Instance</Label>
                <Select
                  value={selectedServer?.id ?? ""}
                  onValueChange={(id) => {
                    setServerId(id);
                    setError(null);
                  }}
                  disabled={isPending || !attachReady}
                >
                  <SelectTrigger id="volume-server">
                    <SelectValue
                      placeholder={
                        servers.isLoading
                          ? "Loading instances"
                          : "Choose an instance"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {attachableServers.map((server) => (
                      <SelectItem key={server.id} value={server.id}>
                        {serverLabel(server)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {servers.isError ? (
                  <MutationAlert>
                    <p>Could not load project instances.</p>
                    <Button type="button" size="sm" variant="outline" className="mt-2"
                      loading={servers.isFetching} onClick={() => void servers.refetch()}>
                      <RefreshCw />
                      Retry instance list
                    </Button>
                  </MutationAlert>
                ) : attachReady && !error ? (
                  serverId && !selectedServer ? (
                    <p className="text-sm text-muted-foreground">
                      The selected instance can no longer accept this volume.
                    </p>
                  ) : !attachableServers.length ? (
                    <p className="text-sm text-muted-foreground">
                      No instances can accept this volume.
                    </p>
                  ) : null
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="volume-tag">Device tag</Label>
                <Input
                  id="volume-tag"
                  maxLength={60}
                  value={tag}
                  onChange={(event) => setTag(event.target.value)}
                  placeholder="Optional"
                  disabled={isPending || unconfirmedAttach}
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={deleteOnTermination}
                  onCheckedChange={(value) =>
                    setDeleteOnTermination(Boolean(value))
                  }
                  disabled={isPending || unconfirmedAttach}
                />
                Delete this volume when the instance is deleted
              </label>
            </>
          )}

          {action === "detach" && (
            <div className="space-y-1.5">
              <Label htmlFor="volume-attachment">Attachment</Label>
              <Select
                value={attachmentId}
                onValueChange={setAttachmentId}
                disabled={isPending || unconfirmedDetach || detachReviewStale || reviewedAttachments.length === 0}
              >
                <SelectTrigger id="volume-attachment">
                  <SelectValue placeholder="Choose an attachment" />
                </SelectTrigger>
                <SelectContent>
                  {reviewedAttachments.map((attachment) => (
                    <SelectItem
                      key={attachment.attachmentId}
                      value={attachment.attachmentId}
                    >
                      {attachment.serverId} · {attachment.device}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!unconfirmedDetach && !detachValid ? (
                <p className="text-sm text-muted-foreground">
                  No matching attachment with a reported device is available. Refresh the volume and check its attachments.
                </p>
              ) : null}
            </div>
          )}

          {error || attachIssue ? <MutationAlert>{error || attachIssue}</MutationAlert> : null}
          {action === "backup" && unconfirmedBackup ? (
            <ResourceLink href={volumeBackupsHref(volume.id, null, unconfirmedBackup)}>View backups</ResourceLink>
          ) : null}
          {action === "backup" && !backupValid && !error ? (
            <MutationAlert>The source volume changed or already has a backup in progress. Refresh the volume before trying again.</MutationAlert>
          ) : null}
          {action === "bootable" && !bootableValid && !error ? (
            <MutationAlert>Only available, detached volumes can change bootable status here.</MutationAlert>
          ) : null}
          {action === "retype" && !retypeSourceValid && !error ? (
            <MutationAlert>The volume changed. Close this dialog and review the current volume before trying again.</MutationAlert>
          ) : null}
          {(isCopy || action === "extend") && quotaIssues.length ? (
            <MutationAlert>{quotaIssues.join(" ")}</MutationAlert>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={isPending}
            >
              {unconfirmedAttach ? "Close" : "Cancel"}
            </Button>
            <Button
              type="submit"
              variant={action === "detach" ? "destructive" : "default"}
              loading={isPending}
              disabled={
                isPending ||
                ((action === "edit" || isCopy) &&
                  !name.trim()) ||
                (isCopy && quotaIssues.length > 0) ||
                (action === "backup" && (!backupValid || unconfirmedBackup !== null)) ||
                (action === "backup" && backupMode === "incremental" && !canCreateIncremental) ||
                (action === "bootable" && !bootableValid) ||
                (action === "retype" && !retypeValid) ||
                (action === "extend" && (!extensionValid || quotaIssues.length > 0)) ||
                (action === "attach" && !canSubmitAttach) ||
                (action === "detach" && (!detachValid || unconfirmedDetach || detachReviewStale))
              }
            >
              {isPending ? `${submitLabel}…` : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
