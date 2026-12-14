"use client";

import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Archive, Plus, Scaling, ShieldMinus, Trash2 } from "lucide-react";

import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ShareStatusBadge } from "@/components/SharedFileSystem/ShareStatusBadge";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  GrantShareAccessDialog,
  RevokeShareAccessDialog,
} from "@/components/SharedFileSystem/ShareAccessDialogs";
import { ShareDeletionLocks } from "@/components/SharedFileSystem/ShareDeletionLocks";
import {
  ShareMutationDialog,
  type ShareMutationKind,
} from "@/components/SharedFileSystem/ShareMutationDialog";
import { ShareSnapshotActions } from "@/components/SharedFileSystem/ShareSnapshotActions";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  recycledSharesQueryOptions,
  shareAccessRulesQueryOptions,
  shareDeletionLocksQueryOptions,
  shareExportLocationsQueryOptions,
  shareNetworksQueryOptions,
  shareQueryOptions,
  shareSnapshotsQueryOptions,
} from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  canDeleteShare,
  canEditShare,
  canLockShareDeletion,
  canManageShareAccess,
  canRecycleShare,
  canResizeShare,
  formatManilaStatus,
  isShareAccessRulesSyncing,
  isShareAccessRuleTransitioning,
  isShareTransitioning,
} from "@/lib/openstack/manila-lifecycle";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { shareListHref } from "@/lib/resource-detail-paths";
import type { ManilaShareAccessRule } from "@/types/openstack";

const accessRulesId = "access-rules";

function emptyToDash(value: unknown) {
  return value === null || value === undefined || value === ""
    ? "-"
    : String(value);
}

function booleanToText(value: boolean | null | undefined) {
  return value === null || value === undefined ? "-" : value ? "Yes" : "No";
}

export function ShareDetailClient({
  projectId,
  regionId,
  shareId,
  locksAvailable,
}: {
  projectId?: string;
  regionId?: string;
  shareId: string;
  locksAvailable: boolean;
}) {
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const accessRulesRef = useFocusOnFragment<HTMLElement>(accessRulesId);
  const {
    triggerRef: accessTriggerRef,
    onCloseAutoFocus: onAccessCloseAutoFocus,
  } = useDialogFocusReturn(() => accessRulesRef.current ?? headingRef.current);
  const queryClient = useQueryClient();
  const shareQuery = useMemo(
    () => shareQueryOptions(regionId, projectId, shareId),
    [projectId, regionId, shareId],
  );
  const { data: share } = useSuspenseQuery({
    ...shareQuery,
    refetchInterval: ({ state }) =>
      state.data &&
      (isShareTransitioning(state.data) ||
        isShareAccessRulesSyncing(state.data))
        ? 5_000
        : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const inRecycleBin = share.is_soft_deleted === true;
  const lockOptions = shareDeletionLocksQueryOptions(regionId, projectId);
  const locksQuery = useQuery({
    ...lockOptions,
    enabled: lockOptions.enabled && locksAvailable && !inRecycleBin,
  });
  const locks = locksQuery.data?.filter((lock) => lock.resource_id === shareId);
  const deletionLocked = !!locks?.length;
  const checkingLocks = locksAvailable && locksQuery.isPending;
  const exportOptions = shareExportLocationsQueryOptions(
    regionId,
    projectId,
    shareId,
  );
  const exportsQuery = useQuery({
    ...exportOptions,
    enabled: exportOptions.enabled && !inRecycleBin,
  });
  const networksQuery = useQuery({
    ...shareNetworksQueryOptions(regionId, projectId),
    retry: false,
  });
  const accessRulesQuery = useMemo(
    () => shareAccessRulesQueryOptions(regionId, projectId, shareId),
    [projectId, regionId, shareId],
  );
  const accessQuery = useQuery({
    ...accessRulesQuery,
    enabled: accessRulesQuery.enabled && !inRecycleBin,
    refetchInterval: ({ state }) =>
      state.data?.some(isShareAccessRuleTransitioning) ? 5_000 : false,
  });
  const snapshotOptions = shareSnapshotsQueryOptions(regionId, projectId);
  const snapshotsQuery = useQuery({
    ...snapshotOptions,
    enabled: snapshotOptions.enabled && !inRecycleBin,
    select: (snapshots) =>
      snapshots.filter((snapshot) => snapshot.share_id === shareId),
  });
  const [action, setAction] = useState<ShareMutationKind | null>(null);
  function openAction(
    action: ShareMutationKind,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    triggerRef.current = event.currentTarget;
    setAction(action);
  }
  const [granting, setGranting] = useState(false);
  const [revokeRule, setRevokeRule] = useState<ManilaShareAccessRule | null>(
    null,
  );
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const metadata = useMemo(
    () =>
      Object.entries(share.metadata ?? {}).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    [share.metadata],
  );
  const shareNetworkName = useMemo(
    () =>
      share.share_network_name ||
      networksQuery.data?.find(({ id }) => id === share.share_network_id)
        ?.name ||
      share.share_network_id,
    [networksQuery.data, share.share_network_id, share.share_network_name],
  );
  async function refreshShare(removed: boolean) {
    if (!removed || action === "recycle") {
      await queryClient.invalidateQueries({
        queryKey: shareQuery.queryKey,
        // Keep the detail view mounted until navigation after recycling.
        refetchType: removed ? "none" : "active",
      });
    }
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "manila", "shares"],
    });
    if (action === "recycle") {
      await queryClient.invalidateQueries({
        queryKey: recycledSharesQueryOptions(regionId, projectId).queryKey,
      });
    }
    if (removed) {
      skipFocusReturn();
      router.replace(shareListHref());
    }
  }
  const refreshAccess = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: accessRulesQuery.queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: shareQuery.queryKey }),
    ]);
  }, [accessRulesQuery.queryKey, queryClient, shareQuery.queryKey]);

  if (inRecycleBin) {
    return (
      <div className="space-y-4">
        <h1 className="break-all text-2xl font-semibold">
          {share.name || "Unnamed share"}
        </h1>
        <Badge variant="secondary">In recycle bin</Badge>
        <p className="text-sm text-muted-foreground">
          Scheduled deletion:{" "}
          {formatUtcTimestamp(share.scheduled_to_be_deleted_at)}
        </p>
        <Link
          href="/shared-file-systems/shares/recycle-bin"
          className={buttonVariants({ variant: "outline" })}
        >
          <Archive />
          Open recycle bin
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-screen-xl space-y-4">
      <RecentResourceTracker
        kind="share"
        id={share.id}
        name={share.name || "Unnamed share"}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="truncate text-2xl font-semibold"
          >
            {share.name || "Unnamed share"}
          </h1>
          <p className="truncate font-mono text-sm text-muted-foreground">
            {share.id}
          </p>
          {deletionLocked ? (
            <Badge variant="outline">Deletion locked</Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <ShareSnapshotActions
            getFocusFallback={() => headingRef.current}
            initialShareId={share.id}
            projectId={projectId}
            regionId={regionId}
          />
          <Button
            variant="outline"
            aria-haspopup="dialog"
            disabled={!scope || !canManageShareAccess(share)}
            onClick={(event) => {
              accessTriggerRef.current = event.currentTarget;
              setGranting(true);
            }}
          >
            <Plus className="size-4" />
            Grant access
          </Button>
          <EditActionButton
            label="Edit share"
            aria-haspopup="dialog"
            disabled={!scope || !canEditShare(share)}
            onClick={(event) => openAction("edit", event)}
          />
          <Button
            size="icon"
            variant="outline"
            title="Resize share"
            aria-haspopup="dialog"
            disabled={!scope || !canResizeShare(share)}
            onClick={(event) => openAction("resize", event)}
          >
            <Scaling className="size-4" />
            <span className="sr-only">Resize share</span>
          </Button>
          {share.is_soft_deleted === false ? (
            <Button
              size="icon"
              variant="outline"
              title={deletionLocked ? "Deletion locked" : "Move to recycle bin"}
              aria-haspopup="dialog"
              disabled={
                !scope || checkingLocks || deletionLocked || !canRecycleShare(share)
              }
              onClick={(event) => openAction("recycle", event)}
            >
              <Archive />
              <span className="sr-only">Move to recycle bin</span>
            </Button>
          ) : null}
          <Button
            size="icon"
            variant="outline"
            title={deletionLocked ? "Deletion locked" : "Delete share"}
            aria-haspopup="dialog"
            disabled={
              !scope || checkingLocks || deletionLocked || !canDeleteShare(share)
            }
            onClick={(event) => openAction("delete", event)}
            tone="danger"
          >
            <Trash2 className="size-4" />
            <span className="sr-only">Delete share</span>
          </Button>
        </div>
      </div>

      <div className="space-y-6 rounded-md border bg-card p-4 text-card-foreground">
        {locksAvailable && scope ? (
          <ShareDeletionLocks
            canAdd={
              canLockShareDeletion(share) &&
              normalizeMutationProjectId(share.project_id) ===
                normalizeMutationProjectId(scope.projectId)
            }
            failed={locksQuery.isError}
            fetching={locksQuery.isFetching}
            locks={locks}
            onRefresh={locksQuery.refetch}
            scope={scope}
            shareId={share.id}
          />
        ) : null}
        <DetailSection title="Share">
          <DetailField label="Name">{emptyToDash(share.name)}</DetailField>
          <DetailField label="ID" className="font-mono text-xs">
            {share.id}
          </DetailField>
          <DetailField label="Description">
            {emptyToDash(share.description)}
          </DetailField>
          <DetailField label="Status">
            <ShareStatusBadge status={share.status} inProgress={isShareTransitioning(share)} />
          </DetailField>
          <DetailField label="Progress">
            {emptyToDash(share.progress)}
          </DetailField>
          <DetailField label="Capacity">{share.size} GiB</DetailField>
          <DetailField label="Protocol">{share.share_proto}</DetailField>
          <DetailField label="Share Type">
            {share.share_type_name || "-"}
          </DetailField>
          <DetailField label="Share Type ID" className="font-mono text-xs">
            {share.share_type || "-"}
          </DetailField>
          <DetailField label="Availability Zone">
            {emptyToDash(share.availability_zone)}
          </DetailField>
          <DetailField label="Visibility">
            {share.is_public ? "Public" : "Project only"}
          </DetailField>
          <DetailField label="Created">
            {formatUtcTimestamp(share.created_at)}
          </DetailField>
          <DetailField label="Access Rules Status">
            {emptyToDash(share.access_rules_status)}
          </DetailField>
          <DetailField label="Task State">
            {emptyToDash(share.task_state)}
          </DetailField>
        </DetailSection>

        <DetailSection title="Placement">
          <DetailField label="Share Network">
            {share.share_network_id ? (
              <ResourceLink
                href={`/shared-file-systems/share-networks/${encodeURIComponent(share.share_network_id)}`}
                title={share.share_network_id}
              >
                {shareNetworkName}
              </ResourceLink>
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="Host" className="font-mono text-xs">
            {emptyToDash(share.host)}
          </DetailField>
          <DetailField label="Share Server ID" className="font-mono text-xs">
            {emptyToDash(share.share_server_id)}
          </DetailField>
          <DetailField label="Share Group ID" className="font-mono text-xs">
            {emptyToDash(share.share_group_id)}
          </DetailField>
          <DetailField label="Source Snapshot ID" className="font-mono text-xs">
            {share.snapshot_id ? (
              <ResourceLink
                href={`/shared-file-systems/snapshots/${encodeURIComponent(share.snapshot_id)}`}
              >
                {share.snapshot_id}
              </ResourceLink>
            ) : (
              "-"
            )}
          </DetailField>
        </DetailSection>

        <DetailSection title="Capabilities">
          <DetailField label="Snapshot Support">
            {booleanToText(share.snapshot_support)}
          </DetailField>
          <DetailField label="Create From Snapshot">
            {booleanToText(share.create_share_from_snapshot_support)}
          </DetailField>
          <DetailField label="Revert To Snapshot">
            {booleanToText(share.revert_to_snapshot_support)}
          </DetailField>
          <DetailField label="Mount Snapshot Support">
            {booleanToText(share.mount_snapshot_support)}
          </DetailField>
          <DetailField label="Has Replicas">
            {booleanToText(share.has_replicas)}
          </DetailField>
          <DetailField label="Replication Type">
            {emptyToDash(share.replication_type)}
          </DetailField>
        </DetailSection>

        <DetailSection title="Export Locations">
          {exportsQuery.isError ? (
            <DetailField label="Export locations">
              Unavailable for the current role.
            </DetailField>
          ) : exportsQuery.isLoading ? (
            <DetailField label="Export locations">Loading</DetailField>
          ) : exportsQuery.data?.length ? (
            exportsQuery.data.map((location, index) => (
              <DetailField
                key={location.id}
                label={
                  location.preferred ? "Preferred" : `Location ${index + 1}`
                }
              >
                <div className="space-y-1.5">
                  <div className="flex min-w-0 items-start gap-1">
                    <span className="min-w-0 flex-1 break-all font-mono text-xs">
                      {location.path}
                    </span>
                    <CopyButton
                      value={location.path}
                      label="Copy export location"
                      copiedLabel="Export location copied"
                      className="shrink-0"
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>Preferred: {booleanToText(location.preferred)}</span>
                    <span>
                      Admin only: {booleanToText(location.is_admin_only)}
                    </span>
                    {location.share_instance_id ? (
                      <span className="font-mono">
                        Share instance: {location.share_instance_id}
                      </span>
                    ) : null}
                  </div>
                </div>
              </DetailField>
            ))
          ) : (
            <DetailField label="Export locations">-</DetailField>
          )}
        </DetailSection>

        <DetailSection title="Metadata">
          {metadata.length ? (
            metadata.map(([key, value]) => (
              <DetailField key={key} label={key}>
                {value}
              </DetailField>
            ))
          ) : (
            <DetailField label="Metadata">-</DetailField>
          )}
        </DetailSection>
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">Snapshots</h2>
          <p className="text-sm text-muted-foreground">
            Point-in-time copies created from this share.
          </p>
        </div>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {snapshotsQuery.isError ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    Snapshots are unavailable for the current role.
                  </TableCell>
                </TableRow>
              ) : snapshotsQuery.isLoading ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    Loading snapshots
                  </TableCell>
                </TableRow>
              ) : snapshotsQuery.data?.length ? (
                snapshotsQuery.data.map((snapshot) => (
                  <TableRow key={snapshot.id}>
                    <TableCell>
                      <ResourceLink
                        href={`/shared-file-systems/snapshots/${encodeURIComponent(snapshot.id)}`}
                      >
                        {snapshot.name || snapshot.id}
                      </ResourceLink>
                    </TableCell>
                    <TableCell>{formatManilaStatus(snapshot.status)}</TableCell>
                    <TableCell>{snapshot.size} GiB</TableCell>
                    <TableCell>
                      {formatUtcTimestamp(snapshot.created_at)}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    No snapshots have been created from this share.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <section
        ref={accessRulesRef}
        id={accessRulesId}
        tabIndex={-1}
        aria-labelledby="access-rules-heading"
        className="scroll-mt-24 space-y-3"
      >
        <div>
          <h2 id="access-rules-heading" className="text-base font-semibold">
            Access rules
          </h2>
          <p className="text-sm text-muted-foreground">
            Clients must match an access rule before they can mount an export.
          </p>
        </div>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-16">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accessQuery.isError ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    Access rules are unavailable for the current role.
                  </TableCell>
                </TableRow>
              ) : accessQuery.isLoading ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    Loading access rules
                  </TableCell>
                </TableRow>
              ) : accessQuery.data?.length ? (
                accessQuery.data.map((rule) => (
                  <TableRow key={rule.id}>
                    <TableCell className="font-mono text-xs">
                      {rule.access_to}
                    </TableCell>
                    <TableCell>{rule.access_type}</TableCell>
                    <TableCell>
                      {rule.access_level === "rw"
                        ? "Read and write"
                        : "Read only"}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {formatManilaStatus(rule.state)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Revoke access"
                        aria-haspopup="dialog"
                        disabled={!scope || !canManageShareAccess(share)}
                        onClick={(event) => {
                          accessTriggerRef.current = event.currentTarget;
                          setRevokeRule(rule);
                        }}
                        tone="danger"
                      >
                        <ShieldMinus className="size-4" />
                        <span className="sr-only">Revoke access</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    No access rules. This share cannot be mounted by a client.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      {action && scope ? (
        <ShareMutationDialog
          onCloseAutoFocus={onCloseAutoFocus}
          key={action}
          action={action}
          onComplete={refreshShare}
          onOpenChange={() => setAction(null)}
          scope={scope}
          share={share}
        />
      ) : null}
      {granting && scope ? (
        <GrantShareAccessDialog
          onCloseAutoFocus={onAccessCloseAutoFocus}
          onComplete={refreshAccess}
          onOpenChange={() => setGranting(false)}
          scope={scope}
          shareId={share.id}
          shareName={share.name || share.id}
        />
      ) : null}
      {revokeRule && scope ? (
        <RevokeShareAccessDialog
          key={revokeRule.id}
          onCloseAutoFocus={onAccessCloseAutoFocus}
          onComplete={() => {
            accessTriggerRef.current = null;
            return refreshAccess();
          }}
          onOpenChange={() => setRevokeRule(null)}
          rule={revokeRule}
          scope={scope}
          shareId={share.id}
          shareName={share.name || share.id}
        />
      ) : null}
    </div>
  );
}
