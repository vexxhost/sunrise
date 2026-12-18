"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";

import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { CinderStatusWithMessages } from "@/components/Volume/CinderStatusWithMessages";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { SnapshotDeleteDialog } from "@/components/Volume/SnapshotDeleteDialog";
import { SnapshotSourceVolumeLink } from "@/components/Volume/SnapshotSourceVolumeLink";
import { SnapshotStatusBadge } from "@/components/Volume/SnapshotStatusBadge";
import { VolumeActions } from "@/components/Volume/VolumeActions";
import { Button, buttonVariants } from "@/components/ui/button";
import { snapshotQueryOptions } from "@/hooks/queries/useVolumes";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { snapshotListHref, volumeSnapshotsHref } from "@/lib/resource-detail-paths";
import { cinderSourceVolumeId } from "@/lib/openstack/cinder-source-volume";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  canDeleteSnapshot,
  isSnapshotTransitioning,
} from "@/lib/openstack/storage-lifecycle";

interface SnapshotDetailClientProps {
  apiVersion: string;
  projectId?: string;
  regionId?: string;
  snapshotId: string;
}

function formatOptionalBoolean(value: boolean | undefined) {
  if (value === undefined) return "-";
  return value ? "Yes" : "No";
}

export function SnapshotDetailClient({
  apiVersion,
  projectId,
  regionId,
  snapshotId,
}: SnapshotDetailClientProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const query = useMemo(
    () => snapshotQueryOptions(regionId, projectId, snapshotId, apiVersion),
    [apiVersion, projectId, regionId, snapshotId],
  );
  const { data: snapshot } = useSuspenseQuery({
    ...query,
    refetchInterval: ({ state }) =>
      state.data && isSnapshotTransitioning(state.data) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const ownsSnapshot = Boolean(
    projectId &&
    normalizeMutationProjectId(projectId) ===
      normalizeMutationProjectId(snapshot["os-extended-snapshot-attributes:project_id"]),
  );
  const sourceVolumeId = cinderSourceVolumeId.safeParse(snapshot.volume_id).data;
  const metadata = useMemo(
    () => Object.entries(snapshot.metadata ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    [snapshot.metadata],
  );
  const refreshAfterDelete = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "snapshots"],
    });
  }, [projectId, queryClient, regionId]);
  function navigateAfterDelete() {
    skipFocusReturn();
    router.replace(snapshotListHref());
  }

  return (
    <div className="max-w-screen-xl space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={headingRef}
            id="volume-snapshot-heading"
            tabIndex={-1}
            className="truncate text-2xl font-semibold tracking-tight"
          >
            {snapshot.name || "Unnamed snapshot"}
          </h1>
          <p className="truncate font-mono text-sm text-muted-foreground">
            {snapshot.id}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <VolumeActions
            key={JSON.stringify([regionId, projectId, snapshot.id])}
            focusAfterCloseId="volume-snapshot-heading"
            projectId={projectId}
            regionId={regionId}
            source={{ kind: "snapshot", resource: snapshot }}
          />
          {snapshot.status === "available" && projectId && regionId ? (
            <Link
              className={buttonVariants({ variant: "outline", size: "lg" })}
              href={`/compute/instances?${new URLSearchParams({ create: "instance", bootSnapshot: snapshot.id })}`}
            >
              <Plus className="size-4" />
              Launch instance
            </Link>
          ) : null}
          <Button
            ref={triggerRef}
            aria-haspopup="dialog"
            variant="outline"
            disabled={!canDeleteSnapshot(snapshot)}
            onClick={() => setDeleteOpen(true)}
            tone="danger"
            size="lg"
          >
            <Trash2 className="size-4" />
            Delete
          </Button>
        </div>
      </div>

      <div className="space-y-6 rounded-md border bg-card p-4 text-card-foreground">
        <DetailSection title="Snapshot">
          <DetailField label="Name">{snapshot.name || "-"}</DetailField>
          <DetailField label="ID" className="font-mono text-xs">{snapshot.id}</DetailField>
          <DetailField label="Description">{snapshot.description || "-"}</DetailField>
          <DetailField label="Status">
            <CinderStatusWithMessages resourceId={ownsSnapshot && regionId ? snapshot.id : undefined}>
              <SnapshotStatusBadge snapshot={snapshot} />
            </CinderStatusWithMessages>
          </DetailField>
          <DetailField label="Progress">
            {snapshot["os-extended-snapshot-attributes:progress"] || "-"}
          </DetailField>
          <DetailField label="Size">{snapshot.size} GiB</DetailField>
          <DetailField label="Source volume">
            <div className="space-y-1">
              <SnapshotSourceVolumeLink volumeId={snapshot.volume_id} />
              {ownsSnapshot && regionId && sourceVolumeId ? (
                <ResourceLink
                  href={volumeSnapshotsHref(sourceVolumeId)}
                  prefetch={false}
                  className="block text-xs"
                >
                  View snapshots from this volume
                </ResourceLink>
              ) : null}
            </div>
          </DetailField>
          <DetailField label="Created">{snapshot.created_at}</DetailField>
          <DetailField label="Updated">{snapshot.updated_at || "-"}</DetailField>
          <DetailField label="Consumes Quota">
            {formatOptionalBoolean(snapshot.consumes_quota)}
          </DetailField>
        </DetailSection>
        <DetailSection title="Metadata">
          {metadata.length ? metadata.map(([key, value]) => (
            <DetailField key={key} label={key} className="font-mono text-xs">
              {typeof value === "string" ? value : JSON.stringify(value)}
            </DetailField>
          )) : <DetailField label="Metadata">-</DetailField>}
        </DetailSection>
      </div>

      {deleteOpen ? (
        <SnapshotDeleteDialog
          snapshots={[snapshot]}
          projectId={projectId}
          regionId={regionId}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterDelete}
          onDeleteSuccess={navigateAfterDelete}
          onOpenChange={() => setDeleteOpen(false)}
        />
      ) : null}
    </div>
  );
}
