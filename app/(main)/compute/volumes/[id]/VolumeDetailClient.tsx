"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Camera, Link2, Link2Off, Scaling, Trash2 } from "lucide-react";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  VolumeDiagnostics,
  VolumeRelatedResources,
  VolumeSummary,
} from "@/components/Volume/VolumeDetailSections";
import {
  VolumeMutationDialog,
  type VolumeMutationKind,
} from "@/components/Volume/VolumeMutationDialog";
import {
  canAttachVolume,
  canDeleteVolume,
  canDetachVolume,
  canEditVolume,
  canExtendVolume,
  canSnapshotVolume,
  isVolumeTransitioning,
} from "@/lib/openstack/storage-lifecycle";
import { normalizeMutationProjectId } from "@/lib/mutations";

interface VolumeDetailClientProps {
  apiVersion: string;
  volumeId: string;
  regionId?: string;
  projectId?: string;
}

export function VolumeDetailClient({
  apiVersion,
  volumeId,
  regionId,
  projectId,
}: VolumeDetailClientProps) {
  const queryClient = useQueryClient();
  const { messages } = useOperations();
  const router = useRouter();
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
  const extensionPending = messages.some(
    (entry) =>
      entry.kind === "volume-extend" &&
      entry.resourceId === volume.id &&
      entry.state === "pending",
  );
  const ownsVolume = Boolean(
    projectId &&
    normalizeMutationProjectId(projectId) ===
      normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]),
  );
  const refreshAfterAction = useCallback(async () => {
    if (action !== "delete") {
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
    }
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "volumes"],
    });
  }, [action, projectId, query.queryKey, queryClient, regionId]);
  const navigateAfterDelete = useCallback(() => {
    router.replace("/compute/volumes");
  }, [router]);

  return (
    <div className="max-w-screen-xl space-y-6">
      <RecentResourceTracker
        kind="volume"
        id={volume.id}
        name={volume.name || "Unnamed volume"}
      />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold wrap-anywhere">
            {volume.name || "Unnamed volume"}
          </h1>
          <div className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 font-mono text-xs text-muted-foreground wrap-anywhere">
              {volume.id}
            </span>
            <CopyButton
              size="icon-xs"
              value={volume.id}
              label="Copy volume ID"
              className="shrink-0"
            />
          </div>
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
            title="Attach volume"
            disabled={!canAttachVolume(volume)}
            onClick={() => setAction("attach")}
          >
            <Link2 className="size-4" />
            <span className="hidden sm:inline">Attach</span>
          </Button>
          <Button
            variant="outline"
            size="icon-lg"
            className="sm:w-auto sm:px-4"
            aria-label="Create snapshot"
            title="Create snapshot"
            disabled={!canSnapshotVolume(volume)}
            onClick={() => setAction("snapshot")}
          >
            <Camera className="size-4" />
            <span className="hidden sm:inline">Snapshot</span>
          </Button>
          <EditActionButton
            iconOnlyOnMobile
            label="Edit volume"
            disabled={!canEditVolume(volume)}
            onClick={() => setAction("edit")}
          />
          {ownsVolume ? (
            <Button
              variant="outline"
              size="icon-lg"
              className="sm:w-auto sm:px-4"
              aria-label="Extend volume"
              title="Extend volume"
              disabled={!canExtendVolume(volume) || extensionPending}
              onClick={() => setAction("extend")}
            >
              <Scaling className="size-4" />
              <span className="hidden sm:inline">Extend</span>
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="icon-lg"
            aria-label="Detach volume"
            title="Detach volume"
            disabled={!canDetachVolume(volume)}
            onClick={() => setAction("detach")}
          >
            <Link2Off className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon-lg"
            aria-label="Delete volume"
            title="Delete volume"
            disabled={!canDeleteVolume(volume)}
            onClick={() => setAction("delete")}
            tone="danger"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>

      <VolumeSummary volume={volume} />
      <VolumeRelatedResources volume={volume} />
      <VolumeDiagnostics volume={volume} />

      {action ? (
        <VolumeMutationDialog
          key={`${action}-${volume.id}`}
          action={action}
          volumes={[volume]}
          projectId={projectId}
          regionId={regionId}
          onComplete={refreshAfterAction}
          onDeleteSuccess={navigateAfterDelete}
          onOpenChange={() => setAction(null)}
        />
      ) : null}
    </div>
  );
}
