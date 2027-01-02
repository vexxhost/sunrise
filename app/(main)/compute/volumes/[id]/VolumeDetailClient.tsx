"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Archive, Camera, Link2, Link2Off, Scaling, Trash2 } from "lucide-react";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import { useVolumeAttachmentRefresh } from "@/hooks/useVolumeAttachmentRefresh";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Button } from "@/components/ui/button";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import {
  VolumeDiagnostics,
  VolumeRelatedResources,
  VolumeSummary,
} from "@/components/Volume/VolumeDetailSections";
import {
  VolumeMutationDialog,
  type VolumeMutationKind,
} from "@/components/Volume/VolumeMutationDialog";
import { VolumeSnapshots } from "@/components/Volume/VolumeSnapshots";
import { snapshotPagesKey } from "@/hooks/queries/useCinderSnapshotPage";
import { VolumeActions } from "@/components/Volume/VolumeActions";
import { VolumeMetadataEditor } from "@/components/Volume/VolumeMetadataEditor";
import { VolumeTransferRequest } from "@/components/Volume/VolumeTransferRequest";
import {
  canAttachVolume,
  canDeleteVolume,
  canDetachVolume,
  canEditVolume,
  canExtendVolume,
  canSnapshotVolume,
  isAvailableDetachedVolume,
  isVolumeTransitioning,
  volumeBootableFlag,
} from "@/lib/openstack/storage-lifecycle";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { compareMicroversions } from "@/lib/openstack/capabilities";
import {
  CINDER_ATTACHED_VOLUME_EXTEND_MICROVERSION,
  getCinderAttachedVolumeExtendTarget,
} from "@/lib/openstack/cinder-volume-extend-receipt";
import { CINDER_VOLUME_METADATA_ETAG_MICROVERSION } from "@/lib/openstack/cinder-volume-metadata";
import { cinderRetypeTypeId } from "@/lib/openstack/cinder-volume-retype-receipt";
import { canRequestCinderTransfer, CINDER_TRANSFER_MICROVERSION } from "@/lib/openstack/cinder-transfer";
import { volumeListHref } from "@/lib/resource-detail-paths";
import { VolumeLinkUnavailable } from "@/components/Volume/VolumeLinkUnavailable";

interface VolumeDetailClientProps {
  apiVersion: string;
  volumeId: string;
  regionId?: string;
  projectId?: string;
  requireOwnedVolume: boolean;
  selectedInstanceId?: string;
}

export function VolumeDetailClient({
  apiVersion,
  volumeId,
  regionId,
  projectId,
  requireOwnedVolume,
  selectedInstanceId,
}: VolumeDetailClientProps) {
  useVolumeAttachmentRefresh({ regionId, projectId }, { kind: "volume", id: volumeId });
  const queryClient = useQueryClient();
  const { messages } = useOperations();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(() => headingRef.current);
  const query = useMemo(
    () => volumeQueryOptions(regionId, projectId, volumeId, apiVersion),
    [apiVersion, projectId, regionId, volumeId],
  );
  const { data: volume } = useSuspenseQuery({
    ...query,
    refetchInterval: ({ state }) =>
      state.data && isVolumeTransitioning(state.data) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [action, setAction] = useState<VolumeMutationKind | null>(null);
  function openAction(
    action: VolumeMutationKind,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    triggerRef.current = event.currentTarget;
    setAction(action);
  }
  const extensionPending = messages.some(
    (entry) =>
      entry.kind === "volume-extend" &&
      entry.resourceId === volume.id &&
      entry.state === "pending",
  );
  const retypePending = messages.some(
    (entry) => entry.kind === "volume-retype" && entry.resourceId === volume.id && entry.state === "pending",
  );
  const backupPending = messages.some(
    (entry) => entry.kind === "volume-backup-create" && entry.sourceId === volume.id && entry.state === "pending",
  );
  const ownsVolume = Boolean(
    projectId &&
    normalizeMutationProjectId(projectId) ===
      normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]),
  );
  const microversion = /^volume (3\.\d+)$/.exec(apiVersion)?.[1];
  const allowAttachedExtension = microversion != null &&
    compareMicroversions(microversion, CINDER_ATTACHED_VOLUME_EXTEND_MICROVERSION) >= 0;
  const extendable = canExtendVolume(volume) ||
    (allowAttachedExtension && Boolean(getCinderAttachedVolumeExtendTarget(volume)));
  const metadataSupported = microversion != null &&
    compareMicroversions(microversion, CINDER_VOLUME_METADATA_ETAG_MICROVERSION) >= 0;
  const canChangeBootable = ownsVolume && regionId &&
    isAvailableDetachedVolume(volume) && volumeBootableFlag(volume.bootable) !== null;
  const refreshAfterAction = useCallback(async () => {
    if (action === "snapshot") {
      await queryClient.invalidateQueries({
        queryKey: snapshotPagesKey({ regionId, projectId }, volume.id),
      });
    }
    if (action !== "delete") {
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
    }
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "volumes"],
    });
    if (action === "bootable") {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [regionId, projectId, "nova-boot-volume", volume.id] }),
        queryClient.invalidateQueries({ queryKey: [regionId, projectId, "nova-boot-volume-candidates"] }),
        queryClient.invalidateQueries({ queryKey: [regionId, projectId, "nova-boot-snapshot"] }),
      ]);
    }
  }, [action, projectId, query.queryKey, queryClient, regionId, volume.id]);
  function navigateAfterDelete() {
    skipFocusReturn();
    router.replace(volumeListHref());
  }

  if (requireOwnedVolume && (!ownsVolume || volume.id !== volumeId))
    return <VolumeLinkUnavailable />;

  return (
    <div className="max-w-screen-xl space-y-6">
      <RecentResourceTracker
        kind="volume"
        id={volume.id}
        name={volume.name || "Unnamed volume"}
      />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={headingRef}
            id="volume-detail-heading"
            tabIndex={-1}
            className="text-2xl font-semibold wrap-anywhere"
          >
            {volume.name || "Unnamed volume"}
          </h1>
          <ResourceDetailId id={volume.id} label="Copy volume ID" />
          {volume.description && (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {volume.description}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 sm:gap-2 lg:shrink-0">
          <Button
            variant="outline"
            size="icon-lg"
            className="sm:w-auto sm:px-4"
            aria-label="Attach volume"
            aria-haspopup="dialog"
            title="Attach volume"
            disabled={!canAttachVolume(volume)}
            onClick={(event) => openAction("attach", event)}
          >
            <Link2 className="size-4" />
            <span className="hidden sm:inline">Attach</span>
          </Button>
          <Button
            variant="outline"
            size="icon-lg"
            className="sm:w-auto sm:px-4"
            aria-label="Create snapshot"
            aria-haspopup="dialog"
            title="Create snapshot"
            disabled={!canSnapshotVolume(volume)}
            onClick={(event) => openAction("snapshot", event)}
          >
            <Camera className="size-4" />
            <span className="hidden sm:inline">Snapshot</span>
          </Button>
          {ownsVolume ? (
            <Button
              variant="outline"
              size="icon-lg"
              className="sm:w-auto sm:px-4"
              aria-label="Create backup"
              aria-haspopup="dialog"
              title="Create backup"
              disabled={!isAvailableDetachedVolume(volume) || backupPending}
              onClick={(event) => openAction("backup", event)}
            >
              <Archive className="size-4" />
              <span className="hidden sm:inline">Backup</span>
            </Button>
          ) : null}
          <VolumeActions
            key={JSON.stringify([regionId, projectId, volume.id])}
            focusAfterCloseId="volume-detail-heading"
            projectId={projectId}
            regionId={regionId}
            source={{ kind: "volume", resource: volume }}
          />
          {ownsVolume && regionId && projectId && microversion &&
          compareMicroversions(microversion, CINDER_TRANSFER_MICROVERSION) >= 0 ? (
            <VolumeTransferRequest
              key={JSON.stringify(["transfer-request", regionId, projectId, volume.id])}
              scope={{ regionId, projectId }}
              volume={volume}
              eligible={canRequestCinderTransfer(volume)}
            />
          ) : null}
          <EditActionButton
            iconOnlyOnMobile
            label="Edit volume"
            aria-haspopup="dialog"
            disabled={!canEditVolume(volume)}
            onClick={(event) => openAction("edit", event)}
          />
          {ownsVolume ? (
            <Button
              variant="outline"
              size="icon-lg"
              className="sm:w-auto sm:px-4"
              aria-label="Extend volume"
              aria-haspopup="dialog"
              title="Extend volume"
              disabled={!extendable || extensionPending}
              onClick={(event) => openAction("extend", event)}
            >
              <Scaling className="size-4" />
              <span className="hidden sm:inline">Extend</span>
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="icon-lg"
            aria-label="Detach volume"
            aria-haspopup="dialog"
            title="Detach volume"
            disabled={!canDetachVolume(volume)}
            onClick={(event) => openAction("detach", event)}
          >
            <Link2Off className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon-lg"
            aria-label="Delete volume"
            aria-haspopup="dialog"
            title="Delete volume"
            disabled={!canDeleteVolume(volume)}
            onClick={(event) => openAction("delete", event)}
            tone="danger"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>

      <VolumeSummary
        volume={volume}
        showBackups={ownsVolume && Boolean(regionId)}
        showMessages={ownsVolume && Boolean(regionId)}
        showTransfers={ownsVolume && volume.status === "awaiting-transfer"}
        bootableAction={canChangeBootable ? (
          <EditActionButton
            compact
            label="Change bootable status"
            aria-haspopup="dialog"
            onClick={(event) => openAction("bootable", event)}
          />
        ) : null}
        typeAction={ownsVolume && regionId && cinderRetypeTypeId.safeParse(volume.volume_type_id).success ? (
          <EditActionButton
            compact
            label="Change volume type"
            aria-haspopup="dialog"
            disabled={!isAvailableDetachedVolume(volume) || Boolean(volume.group_id || volume.consistencygroup_id) || retypePending}
            onClick={(event) => openAction("retype", event)}
          />
        ) : null}
      />
      <VolumeRelatedResources
        volume={volume}
        selectedInstanceId={selectedInstanceId}
        scope={projectId && regionId ? { projectId, regionId } : undefined}
      />
      {regionId && projectId ? (
        <VolumeSnapshots
          key={JSON.stringify([regionId, projectId, volume.id])}
          regionId={regionId}
          projectId={projectId}
          volumeId={volume.id}
        />
      ) : null}
      <VolumeDiagnostics
        volume={volume}
        metadataAction={ownsVolume && metadataSupported && regionId && projectId ? (
          <VolumeMetadataEditor
            key={JSON.stringify([regionId, projectId, volume.id])}
            scope={{ regionId, projectId }}
            volumeId={volume.id}
            disabled={!canEditVolume(volume)}
          />
        ) : null}
      />

      {action ? (
        <VolumeMutationDialog
          key={`${action}-${volume.id}`}
          action={action}
          allowAttachedExtension={allowAttachedExtension}
          volumes={[volume]}
          projectId={projectId}
          regionId={regionId}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterAction}
          onDeleteSuccess={navigateAfterDelete}
          onOpenChange={() => setAction(null)}
        />
      ) : null}
    </div>
  );
}
