"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Volume } from "@/types/openstack";
import { Server } from "@/types/openstack";
import type { useInstanceVolumeReads } from "@/hooks/queries/useInstanceVolumeReads";
import { useRegisterVolumeAttachment } from "@/hooks/useRegisterVolumeAttachment";
import { useEffect, useState, useTransition } from "react";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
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
  canDetachVolume,
  volumeDetachPollState,
} from "@/lib/openstack/storage-lifecycle";
import { Link2Off, RefreshCw } from "lucide-react";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";

interface VolumeInfoProps {
  server: Server;
  regionId?: string;
  projectId?: string;
  attachmentPolicySupport: OpenStackFeatureSupport;
  storage: ReturnType<typeof useInstanceVolumeReads>;
  bootImage?: {
    id: string;
    name?: string;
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
  attachmentPolicySupport,
  bootImage,
  storage,
}: VolumeInfoProps) {
  const queryClient = useQueryClient();
  const registerAttachment = useRegisterVolumeAttachment();
  const [detachTarget, setDetachTarget] = useState<Volume | null>(null);
  const [detachError, setDetachError] = useState<string | null>(null);
  const [detachPending, startDetach] = useTransition();
  const [attachmentPolicyTarget, setAttachmentPolicyTarget] = useState<
    string | null
  >(null);
  const [attachmentPolicyError, setAttachmentPolicyError] = useState<
    string | null
  >(null);
  const [attachmentPolicyPending, startAttachmentPolicyUpdate] =
    useTransition();
  const canRead = Boolean(regionId && projectId);
  const { volumeReads, rootVolumeId, attachmentsById, rolesById } = storage;
  const settledDetachmentKey = volumeReads
    .filter(
      ({ attachment, query, volume }) =>
        attachment.sunrise_detaching &&
        (query.isError ||
          (volume && volumeDetachPollState(volume, server.id) !== "pending")),
    )
    .map(({ attachment }) => attachment.id)
    .sort()
    .join(",");

  useEffect(() => {
    if (!settledDetachmentKey) return;
    void Promise.all([
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "server", server.id],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "servers"],
      }),
    ]);
  }, [projectId, queryClient, regionId, server.id, settledDetachmentKey]);

  const volumeImage = bootImage ? undefined : storage.rootVolumeImage;
  const imageId = bootImage?.id || volumeImage?.image_id;
  const imageName = bootImage?.name || volumeImage?.image_name;

  const canEditAttachment = (id: string) =>
    rolesById.get(id) === "data" && canModifyServerAttachments(server);
  const canDetachAttachedVolume = (volume: Volume) =>
    canEditAttachment(volume.id) && canDetachVolume(volume);

  const confirmDetach = () => {
    if (!detachTarget || !projectId || !regionId) return;
    const volume = volumeReads.find(
      ({ volume }) => volume?.id === detachTarget.id,
    )?.volume;
    if (!volume || !canDetachAttachedVolume(volume)) {
      setDetachError("This volume is no longer available to detach.");
      return;
    }
    startDetach(async () => {
      setDetachError(null);
      const result = await detachVolumeAction(
        { projectId, regionId },
        { volumeId: detachTarget.id, serverId: server.id },
      );
      if (!result.ok) {
        setDetachError(result.error.message);
        return;
      }
      registerAttachment("detach", volume, server.id, result);
      const detachedId = detachTarget.id;
      const markDetaching = (current: Server | undefined) =>
        current
          ? {
              ...current,
              "os-extended-volumes:volumes_attached": (
                current["os-extended-volumes:volumes_attached"] ?? []
              ).map((attachment) =>
                attachment.id === detachedId
                  ? { ...attachment, sunrise_detaching: true }
                  : attachment,
              ),
            }
          : current;
      queryClient.setQueryData<Server>(
        [regionId, projectId, "server", server.id],
        markDetaching,
      );
      queryClient.setQueryData<Server[]>(
        [regionId, projectId, "servers"],
        (current) =>
          current?.map((item) =>
            item.id === server.id ? (markDetaching(item) ?? item) : item,
          ),
      );
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volumes"],
        }),
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "volume", detachedId],
        }),
      ]);
      setDetachTarget(null);
    });
  };

  const updateDeleteWithInstance = (
    volume: Volume,
    deleteOnTermination: boolean,
  ) => {
    if (!projectId || !regionId || !canEditAttachment(volume.id)) return;
    setAttachmentPolicyTarget(volume.id);
    startAttachmentPolicyUpdate(async () => {
      setAttachmentPolicyError(null);
      const result = await updateVolumeAttachmentAction(
        { projectId, regionId },
        {
          volumeId: volume.id,
          serverId: server.id,
          deleteOnTermination,
        },
      );
      if (!result.ok) {
        setAttachmentPolicyError(result.error.message);
        setAttachmentPolicyTarget(null);
        return;
      }

      const updateServer = (current: Server | undefined) =>
        current
          ? {
              ...current,
              "os-extended-volumes:volumes_attached": (
                current["os-extended-volumes:volumes_attached"] ?? []
              ).map((attachment) =>
                attachment.id === volume.id
                  ? {
                      ...attachment,
                      delete_on_termination: deleteOnTermination,
                    }
                  : attachment,
              ),
            }
          : current;

      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "server", server.id],
        }),
        queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "servers"],
        }),
      ]);
      queryClient.setQueryData<Server>(
        [regionId, projectId, "server", server.id],
        updateServer,
      );
      queryClient.setQueryData<Server[]>(
        [regionId, projectId, "servers"],
        (current) =>
          current?.map((item) =>
            item.id === server.id ? (updateServer(item) ?? item) : item,
          ),
      );
      setAttachmentPolicyTarget(null);
    });
  };

  return (
    <>
      <DetailSection title="Storage and boot">
        <DetailField label="Boot source">
          {bootImage && !bootImage.name ? (
            <StorageReadStatus
              kind="Image"
              id={bootImage.id}
              loading={bootImage.loading}
              retrying={bootImage.retrying}
              onRetry={bootImage.onRetry}
            />
          ) : imageId ? (
            <div className="min-w-0">
              <ResourceLink
                href={`/compute/images/${encodeURIComponent(imageId)}`}
              >
                {imageName || "Image"}
              </ResourceLink>
              <p
                className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
                title={imageId}
              >
                <ResourceLink
                  href={`/compute/images/${encodeURIComponent(imageId)}`}
                  className="font-mono text-xs"
                >
                  {imageId}
                </ResourceLink>
              </p>
            </div>
          ) : imageName ? (
            imageName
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
        {volumeReads.length > 0 ? (
          volumeReads.map(({ attachment: serverAttachment, query, volume }) => {
            if (!volume) {
              return (
                <DetailField key={serverAttachment.id} label="Attached volume">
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
            const updatingPolicy =
              attachmentPolicyPending && attachmentPolicyTarget === volume.id;
            const detaching = Boolean(serverAttachment?.sunrise_detaching);

            return (
              <DetailField key={volume.id} label="Attached volume">
                <div className="min-w-0 space-y-2">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <ResourceLink
                        href={`/compute/volumes/${encodeURIComponent(volume.id)}`}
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
                            : "Detach volume"
                      }
                      disabled={detaching || !canDetachAttachedVolume(volume)}
                      onClick={() => {
                        setDetachError(null);
                        setDetachTarget(volume);
                      }}
                    >
                      <Link2Off className="size-4" />
                    </Button>
                  </div>
                  {role !== "root" && !detaching ? (
                    <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={Boolean(
                          serverAttachment?.delete_on_termination,
                        )}
                        disabled={
                          attachmentPolicyPending ||
                          !canEditAttachment(volume.id) ||
                          attachmentPolicySupport.status === "unsupported"
                        }
                        onCheckedChange={(checked) =>
                          updateDeleteWithInstance(volume, checked === true)
                        }
                      />
                      <span>Delete with instance</span>
                      {updatingPolicy ? <Spinner className="size-3" /> : null}
                    </label>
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
        {attachmentPolicySupport.status === "unsupported" ? (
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
        {detachError ? <MutationAlert>{detachError}</MutationAlert> : null}
      </DetailSection>

      <MutationConfirmationDialog
        open={detachTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDetachTarget(null);
            setDetachError(null);
          }
        }}
        title="Detach volume?"
        description="The guest will lose access to this block device. Unmount filesystems before detaching to avoid data loss."
        confirmLabel="Detach volume"
        pendingLabel="Detaching"
        pending={detachPending}
        error={detachError}
        variant="destructive"
        onConfirm={confirmDetach}
      >
        {detachTarget ? (
          <div className="rounded-md border px-3 py-2 text-sm">
            {detachTarget.name || detachTarget.id} · {detachTarget.size} GiB
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </>
  );
}
