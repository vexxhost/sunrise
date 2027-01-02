"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Server, Volume } from "@/types/openstack";
import type { useInstanceVolumeReads } from "@/hooks/queries/useInstanceVolumeReads";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { useRegisterVolumeAttachment } from "@/hooks/useRegisterVolumeAttachment";
import { useEffect, useRef, useState, useTransition } from "react";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { instanceConfigurationQueryOptions } from "@/components/Instance/InstanceConfigurationFields";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import {
  detachVolumeAction,
  updateVolumeAttachmentAction,
} from "@/lib/openstack/cinder-actions";
import { canModifyServerAttachments } from "@/lib/openstack/server-lifecycle";
import {
  waitForNovaVolumeAttachmentChange,
  type NovaVolumeAttachmentChange,
} from "@/lib/openstack/nova-volume-attachment-readback";
import { couldBeUnconfirmedNovaWrite } from "@/lib/openstack/nova-mutation-outcome";
import { canDetachVolume } from "@/lib/openstack/storage-lifecycle";
import {
  reviewVolumeAttachment,
  sameReviewedVolumeAttachment,
  type ReviewedVolumeAttachment,
} from "@/lib/openstack/reviewed-volume-attachment";
import { INSTANCE_STORAGE_SECTION_ID } from "@/lib/openstack/nova-instance-navigation";
import { volumeAttachmentsHref } from "@/lib/resource-detail-paths";
import { Link2Off, RefreshCw } from "lucide-react";

interface VolumeInfoProps {
  server: Server;
  regionId?: string;
  projectId?: string;
  storage: ReturnType<typeof useInstanceVolumeReads>;
  selectedVolumeId?: string;
  bootImage?: {
    id: string;
    name?: string;
    recordedName?: string;
    loading: boolean;
    retrying: boolean;
    onRetry?: () => void;
  };
}

function StorageReadStatus({
  kind,
  id,
  loading,
  retrying,
  onRetry,
}: {
  kind: "Image" | "Volume";
  id: string;
  loading: boolean;
  retrying: boolean;
  onRetry?: () => void;
}) {
  return (
    <div className="space-y-1">
      <p role="status" className="text-muted-foreground">
        {loading ? `Loading ${kind.toLowerCase()}...` : `${kind} unavailable`}
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-xs">{id}</span>
        <CopyButton
          value={id}
          size="icon-xs"
          label={`Copy ${kind.toLowerCase()} ID`}
        />
        {!loading && onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={retrying}
            aria-label={`Retry loading ${kind.toLowerCase()} ${id}`}
            onClick={onRetry}
          >
            <RefreshCw />
            Retry
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default function VolumeInfo({
  server,
  regionId,
  projectId,
  bootImage,
  storage,
  selectedVolumeId,
}: VolumeInfoProps) {
  const queryClient = useQueryClient();
  const registerAttachment = useRegisterVolumeAttachment();
  const headingRef = useFocusOnFragment<HTMLHeadingElement>(
    INSTANCE_STORAGE_SECTION_ID,
  );
  const {
    triggerRef: detachTriggerRef,
    onCloseAutoFocus: onDetachCloseAutoFocus,
  } = useDialogFocusReturn(() => headingRef.current);
  const inlineFocusRef = useRef<HTMLButtonElement | null>(null);
  const inFlight = useRef(false);
  const [detachTarget, setDetachTarget] = useState<{
    volume: Volume;
    reviewed: ReviewedVolumeAttachment;
  } | null>(null);
  const [detachError, setDetachError] = useState<string | null>(null);
  const [detachReviewStale, setDetachReviewStale] = useState(false);
  const [detachPending, startDetach] = useTransition();
  const [activeChange, setActiveChange] =
    useState<NovaVolumeAttachmentChange | null>(null);
  const [unconfirmedChanges, setUnconfirmedChanges] = useState<
    ReadonlyMap<string, NovaVolumeAttachmentChange>
  >(() => new Map());
  const [attachmentPolicyError, setAttachmentPolicyError] = useState<
    string | null
  >(null);
  const [policyPending, startPolicy] = useTransition();
  const busy = detachPending || policyPending;
  const canRead = Boolean(regionId && projectId);
  const scope = regionId && projectId ? { regionId, projectId } : undefined;
  const { volumeReads, rootVolumeId, attachmentsById, rolesById } = storage;
  const selectedVolume = selectedVolumeId
    ? volumeReads.find(
        ({ attachment }) => attachment.id.toLowerCase() === selectedVolumeId,
      )
    : undefined;
  const visibleVolumes = selectedVolume
    ? [selectedVolume, ...volumeReads.filter((read) => read !== selectedVolume)]
    : volumeReads;
  const hasAttachmentPolicy = volumeReads.some(
    ({ attachment }) => typeof attachment.delete_on_termination === "boolean",
  );
  const canCheckAttachmentPolicy = canRead && hasAttachmentPolicy;
  const configuration = useQuery({
    ...instanceConfigurationQueryOptions(
      { regionId, projectId: projectId ?? "" },
      server.id,
    ),
    enabled: canCheckAttachmentPolicy,
  });
  const attachmentPolicySupport = configuration.data?.ok
    ? configuration.data.data.attachmentPolicySupport
    : undefined;
  const attachmentPolicyBlocked =
    (canCheckAttachmentPolicy && configuration.isPending) ||
    attachmentPolicySupport?.status === "unsupported";

  useEffect(() => {
    if (busy) return;
    const trigger = inlineFocusRef.current;
    inlineFocusRef.current = null;
    if (trigger && document.activeElement === document.body) {
      const target =
        trigger.isConnected && !trigger.disabled ? trigger : headingRef.current;
      target?.focus({ preventScroll: true });
    }
  }, [busy, headingRef]);

  const reviewAttachment = (volume: Volume) => {
    const attachment = attachmentsById.get(volume.id);
    return attachment && reviewVolumeAttachment(volume.id, attachment);
  };
  const canChangeAttachment = (volume: Volume) =>
    canRead &&
    rolesById.get(volume.id) === "data" &&
    Boolean(reviewAttachment(volume)) &&
    canModifyServerAttachments(server) &&
    canDetachVolume(volume);
  const canSubmitDetach = (volume: Volume) =>
    canChangeAttachment(volume) && !unconfirmedChanges.has(volume.id);
  const detachVolume = volumeReads.find(
    ({ volume }) => volume?.id === detachTarget?.volume.id,
  )?.volume;
  const canConfirmDetach = Boolean(!detachReviewStale && detachVolume && canSubmitDetach(detachVolume) &&
    sameReviewedVolumeAttachment(detachTarget?.reviewed, reviewAttachment(detachVolume)));

  const readServer = () =>
    queryClient.fetchQuery({
      ...serverQueryOptions(regionId, projectId, server.id),
      staleTime: 0,
      retry: false,
    });

  const verifyChange = async (change: NovaVolumeAttachmentChange) => {
    const outcome = await waitForNovaVolumeAttachmentChange(change, readServer);
    setUnconfirmedChanges((current) => {
      const next = new Map(current);
      if (outcome === "unconfirmed") next.set(change.volumeId, change);
      else next.delete(change.volumeId);
      return next;
    });
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "servers"],
    });
    if (change.kind === "detach") {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volumes"],
        }),
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volume", change.volumeId],
        }),
      ]);
    }
  };

  const confirmDetach = () => {
    if (inFlight.current || !detachTarget || !projectId || !regionId) return;
    if (!detachVolume || !canConfirmDetach) {
      setDetachError("The reviewed attachment is no longer available to detach.");
      return;
    }
    const change = { kind: "detach", volumeId: detachVolume.id } as const;
    inFlight.current = true;
    startDetach(async () => {
      setDetachError(null);
      try {
        const result = await detachVolumeAction(
          { projectId, regionId },
          detachTarget.reviewed,
        ).catch(() => undefined);
        if (
          result &&
          !result.ok &&
          !couldBeUnconfirmedNovaWrite(result.error)
        ) {
          setDetachError(result.error.message);
          if (result.error.code === "conflict" && result.error.requestAttempted === false) {
            setDetachReviewStale(true);
          }
          return;
        }
        if (result?.ok)
          registerAttachment("detach", detachVolume, server.id, result);
        detachTriggerRef.current = null;
        setActiveChange(change);
        setDetachTarget(null);
        await verifyChange(change);
      } finally {
        inFlight.current = false;
        setActiveChange(null);
      }
    });
  };

  const updateDeleteWithInstance = (
    volume: Volume,
    previousDeleteOnTermination: boolean,
    trigger: HTMLButtonElement,
  ) => {
    const reviewed = reviewAttachment(volume);
    if (
      inFlight.current ||
      !projectId ||
      !regionId ||
      !reviewed ||
      !canChangeAttachment(volume) ||
      unconfirmedChanges.has(volume.id) ||
      attachmentPolicyBlocked
    )
      return;
    const deleteOnTermination = !previousDeleteOnTermination;
    const change = {
      kind: "policy",
      volumeId: volume.id,
      deleteOnTermination,
    } as const;
    inFlight.current = true;
    if (document.activeElement === trigger) inlineFocusRef.current = trigger;
    setActiveChange(change);
    startPolicy(async () => {
      setAttachmentPolicyError(null);
      try {
        const result = await updateVolumeAttachmentAction(
          { projectId, regionId },
          { ...reviewed, previousDeleteOnTermination, deleteOnTermination },
        ).catch(() => undefined);
        if (
          result &&
          !result.ok &&
          !couldBeUnconfirmedNovaWrite(result.error)
        ) {
          setAttachmentPolicyError(result.error.message);
          await readServer().catch(() => undefined);
          return;
        }
        await verifyChange(change);
      } finally {
        inFlight.current = false;
        setActiveChange(null);
      }
    });
  };

  const recheckChange = (
    change: NovaVolumeAttachmentChange,
    trigger: HTMLButtonElement,
  ) => {
    if (inFlight.current || !canRead) return;
    inFlight.current = true;
    if (document.activeElement === trigger) inlineFocusRef.current = trigger;
    setActiveChange(change);
    startPolicy(async () => {
      try {
        await verifyChange(change);
      } finally {
        inFlight.current = false;
        setActiveChange(null);
      }
    });
  };

  return (
    <>
      <DetailSection
        id={INSTANCE_STORAGE_SECTION_ID}
        title="Storage and boot"
        headingRef={headingRef}
      >
        <DetailField label="Boot source">
          {bootImage && !bootImage.name ? (
            <>
              {bootImage.recordedName ? <p>{bootImage.recordedName}</p> : null}
              <StorageReadStatus
                kind="Image"
                id={bootImage.id}
                loading={bootImage.loading}
                retrying={bootImage.retrying}
                onRetry={bootImage.onRetry}
              />
            </>
          ) : bootImage ? (
            <div className="min-w-0">
              <ResourceLink
                href={`/compute/images/${encodeURIComponent(bootImage.id)}`}
              >
                {bootImage.name}
              </ResourceLink>
              <p
                className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
                title={bootImage.id}
              >
                <ResourceLink
                  href={`/compute/images/${encodeURIComponent(bootImage.id)}`}
                  className="font-mono text-xs"
                >
                  {bootImage.id}
                </ResourceLink>
              </p>
            </div>
          ) : storage.rootVolumeImage?.image_name ? (
            storage.rootVolumeImage.image_name
          ) : rootVolumeId ? (
            "Source image not recorded"
          ) : volumeReads.length > 0 ? (
            volumeReads.some(
              ({ query }) =>
                query.isPending && query.isFetching && !query.errorUpdatedAt,
            ) ? (
              "Loading boot volume..."
            ) : (
              "Boot volume not identifiable"
            )
          ) : (
            "Unknown"
          )}
        </DetailField>
        {selectedVolumeId && !selectedVolume ? (
          <DetailField label="Selected volume">
            <p className="text-muted-foreground">
              This volume is no longer listed among the instance&apos;s attachments.
            </p>
          </DetailField>
        ) : null}
        {visibleVolumes.length > 0 ? (
          visibleVolumes.map(({ attachment: serverAttachment, query, volume }) => {
            const label = serverAttachment === selectedVolume?.attachment
              ? "Selected volume"
              : "Attached volume";
            if (!volume) {
              return (
                <DetailField key={serverAttachment.id} label={label}>
                  <StorageReadStatus
                    kind="Volume"
                    id={serverAttachment.id}
                    loading={query.isFetching && !query.errorUpdatedAt}
                    retrying={query.isFetching}
                    onRetry={canRead ? () => void query.refetch() : undefined}
                  />
                </DetailField>
              );
            }
            const role = rolesById.get(volume.id) ?? "unknown";
            const attachment = attachmentsById.get(volume.id);
            const active =
              activeChange?.volumeId === volume.id ? activeChange : undefined;
            const unconfirmed = unconfirmedChanges.get(volume.id);
            const detaching = active?.kind === "detach";
            const updatingPolicy = active?.kind === "policy";
            const policy = serverAttachment.delete_on_termination;
            const policyUnavailable =
              !canChangeAttachment(volume) ||
              typeof policy !== "boolean" ||
              attachmentPolicyBlocked;

            return (
              <DetailField key={volume.id} label={label}>
                <div className="min-w-0 space-y-2">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <ResourceLink
                        href={volumeAttachmentsHref(volume.id, scope, server.id)}
                        prefetch={false}
                      >
                        {volume.name || volume.id}
                      </ResourceLink>
                      {attachment?.device ? (
                        <span className="text-muted-foreground">
                          {` on ${attachment.device}`}
                        </span>
                      ) : null}
                      {role === "root" ? (
                        <p className="text-xs text-muted-foreground">
                          Root volume
                        </p>
                      ) : detaching ? (
                        <p className="text-xs text-muted-foreground">
                          Detaching
                        </p>
                      ) : role === "unknown" ? (
                        <p className="text-xs text-muted-foreground">
                          Volume role unknown
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0"
                      aria-label={`Detach ${volume.name || volume.id}`}
                      title={
                        role === "root"
                          ? "The root volume cannot be detached"
                          : role === "unknown"
                            ? "Volume role could not be verified"
                            : !reviewAttachment(volume)
                              ? "Attachment ID or device could not be verified"
                            : "Detach volume"
                      }
                      aria-haspopup="dialog"
                      disabled={busy || !canSubmitDetach(volume)}
                      onClick={(event) => {
                        const reviewed = reviewAttachment(volume);
                        if (!reviewed) return;
                        detachTriggerRef.current = event.currentTarget;
                        setDetachError(null);
                        setDetachReviewStale(false);
                        setDetachTarget({ volume, reviewed });
                      }}
                    >
                      <Link2Off className="size-4" />
                    </Button>
                  </div>
                  {role !== "root" &&
                  !detaching &&
                  unconfirmed?.kind !== "detach" ? (
                    <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        aria-label={`Delete with instance: ${volume.name || volume.id}`}
                        checked={
                          typeof policy === "boolean" ? policy : "indeterminate"
                        }
                        disabled={
                          !updatingPolicy && (busy || policyUnavailable)
                        }
                        aria-disabled={
                          updatingPolicy || Boolean(unconfirmed) || undefined
                        }
                        onClick={(event) => {
                          if (
                            typeof policy === "boolean" &&
                            !policyUnavailable
                          ) {
                            updateDeleteWithInstance(
                              volume,
                              policy,
                              event.currentTarget,
                            );
                          }
                        }}
                      />
                      <span>
                        Delete with instance
                        {typeof policy !== "boolean" ? " (not reported)" : null}
                      </span>
                      {updatingPolicy ? <Spinner className="size-3" /> : null}
                    </label>
                  ) : null}
                  {unconfirmed ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span
                        role="status"
                        className="text-xs text-muted-foreground"
                      >
                        {unconfirmed.kind === "detach"
                          ? "Detachment not yet confirmed"
                          : "Policy change not yet confirmed"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || !canRead}
                        loading={Boolean(active)}
                        onClick={(event) =>
                          recheckChange(unconfirmed, event.currentTarget)
                        }
                      >
                        <RefreshCw /> Check status
                      </Button>
                    </div>
                  ) : null}
                </div>
              </DetailField>
            );
          })
        ) : (
          <DetailField label="Root disk">
            {server.flavor.disk} GB instance disk · no persistent volumes
            attached
          </DetailField>
        )}
        {attachmentPolicyError ? (
          <MutationAlert>{attachmentPolicyError}</MutationAlert>
        ) : null}
        {hasAttachmentPolicy && attachmentPolicySupport?.status === "unsupported" ? (
          <MutationAlert
            variant="info"
            title="Delete-with-instance changes unavailable"
          >
            {attachmentPolicySupport.message}
          </MutationAlert>
        ) : null}
        {volumeReads.some(
          ({ volume }) => volume?.status.toLowerCase() === "error_detaching",
        ) ? (
          <MutationAlert>
            A volume could not be detached and remains connected to this
            instance.
          </MutationAlert>
        ) : null}
      </DetailSection>

      <MutationConfirmationDialog
        open={detachTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDetachTarget(null);
            setDetachError(null);
          }
        }}
        onCloseAutoFocus={onDetachCloseAutoFocus}
        title="Detach volume?"
        description="The guest will lose access to this block device. Unmount filesystems before detaching to avoid data loss."
        confirmLabel="Detach volume"
        confirmDisabled={!canConfirmDetach}
        pendingLabel="Detaching"
        pending={detachPending}
        error={
          detachError ??
          (detachTarget && !canConfirmDetach
            ? "The reviewed attachment is no longer available to detach."
            : null)
        }
        variant="destructive"
        onConfirm={confirmDetach}
      >
        {detachTarget ? (
          <div className="space-y-1 rounded-md border px-3 py-2 text-sm wrap-anywhere">
            <p>{detachTarget.volume.name || detachTarget.volume.id} · {detachTarget.volume.size} GiB</p>
            <p className="text-muted-foreground">
              Reported device: <code>{detachTarget.reviewed.device}</code>
            </p>
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </>
  );
}
