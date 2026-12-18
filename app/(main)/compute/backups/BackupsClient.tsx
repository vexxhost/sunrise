"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ChevronLeft, ChevronRight } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  ResourceDetailFact,
  ResourceDetailId,
} from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import { BackupQuotas } from "@/components/Volume/BackupQuotas";
import { CinderStatusWithMessages } from "@/components/Volume/CinderStatusWithMessages";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { listCinderBackupPage, verifyCinderBackupSources } from "@/lib/openstack/cinder-backup-read-actions";
import { projectQuotaQueryOptions } from "@/hooks/queries/useQuotas";
import { formatBackupStatus } from "@/lib/openstack/storage-status";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { resourceDetailHref, volumeBackupsHref } from "@/lib/resource-detail-paths";

type Backup = Extract<
  Awaited<ReturnType<typeof listCinderBackupPage>>,
  { ok: true }
>["data"]["backups"][number];

type BackupScope = { regionId?: string; projectId?: string };

const layout: CompactTableLayout<Backup> = {
  primary: { id: "name", label: "Name" },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: backupName,
};

function backupName(backup: Backup) {
  return backup.name?.trim() || "Unnamed backup";
}

function backupMode(backup: Backup) {
  return backup.is_incremental == null
    ? "Not reported"
    : backup.is_incremental
      ? "Incremental"
      : "Full";
}

function backupSize(backup: Backup) {
  return backup.size == null ? "Not reported" : `${backup.size} GiB`;
}

function BackupStatus({ status }: { status: string }) {
  const state = status.trim().toLowerCase();
  return (
    <ResourceStatusBadge
      label={formatBackupStatus(state)}
      variant={
        state.startsWith("error")
          ? "destructive"
          : state === "available"
            ? "secondary"
            : "outline"
      }
      inProgress={
        state === "creating" || state === "restoring" || state === "deleting"
      }
    />
  );
}

function BackupSources({
  scope,
  volumeId,
  snapshotId,
  showVolumeFilter,
}: {
  scope: BackupScope;
  volumeId: Backup["volume_id"];
  snapshotId: Backup["snapshot_id"];
  showVolumeFilter: boolean;
}) {
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "cinder-backup-sources", volumeId, snapshotId],
    queryFn: () => verifyCinderBackupSources(scope, { volumeId, snapshotId }),
    enabled: Boolean(scope.regionId && scope.projectId && (volumeId || snapshotId)),
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const verified = query.isSuccess && query.fetchStatus === "idle" ? query.data : null;

  return (
    <>
      <ResourceDetailFact
        label="Source volume ID"
        detail={volumeId && (verified?.volume || showVolumeFilter) ? (
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {verified?.volume ? (
              <DialogClose asChild>
                <ResourceLink href={resourceDetailHref("volume", volumeId)} prefetch={false}>
                  View source volume
                </ResourceLink>
              </DialogClose>
            ) : null}
            {showVolumeFilter ? (
              <DialogClose asChild>
                <ResourceLink href={volumeBackupsHref(volumeId)} prefetch={false}>
                  View backups from this volume
                </ResourceLink>
              </DialogClose>
            ) : null}
          </div>
        ) : null}
      >
        {volumeId ? <ResourceDetailId id={volumeId} label="Copy source volume ID" /> : "Not reported"}
      </ResourceDetailFact>
      {snapshotId ? (
        <ResourceDetailFact
          label="Source snapshot ID"
          detail={verified?.snapshot ? (
            <DialogClose asChild>
              <ResourceLink href={resourceDetailHref("instance-snapshot", snapshotId)} prefetch={false}>
                View source snapshot
              </ResourceLink>
            </DialogClose>
          ) : null}
        >
          <ResourceDetailId id={snapshotId} label="Copy source snapshot ID" />
        </ResourceDetailFact>
      ) : null}
    </>
  );
}

function BackupDetails({
  backup,
  scope,
  showVolumeFilter,
}: {
  backup: Backup;
  scope: BackupScope;
  showVolumeFilter: boolean;
}) {
  const name = backupName(backup);
  return (
    <Dialog>
      <ResourceNameCell
        value={name}
        renderTrigger={(trigger) => (
          <DialogTrigger asChild>{trigger}</DialogTrigger>
        )}
      />
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="px-3 wrap-anywhere sm:pl-0">
            {name}
          </DialogTitle>
          <DialogDescription
            className={
              backup.description?.trim()
                ? "whitespace-pre-wrap wrap-anywhere"
                : "sr-only"
            }
          >
            {backup.description?.trim() || "Volume backup details"}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-2 gap-4">
          <ResourceDetailFact label="Status">
            <CinderStatusWithMessages
              resourceId={backup.id}
              renderLink={(link) => <DialogClose asChild>{link}</DialogClose>}
            >
              <BackupStatus status={backup.status} />
            </CinderStatusWithMessages>
          </ResourceDetailFact>
          <ResourceDetailFact label="Mode">
            {backupMode(backup)}
          </ResourceDetailFact>
          <ResourceDetailFact label="Volume size">
            {backupSize(backup)}
          </ResourceDetailFact>
          <ResourceDetailFact label="Dependent backups">
            {backup.has_dependent_backups == null
              ? "Not reported"
              : backup.has_dependent_backups
                ? "Yes"
                : "No"}
          </ResourceDetailFact>
          <ResourceDetailFact label="Created">
            {formatUtcTimestamp(backup.created_at)}
          </ResourceDetailFact>
          <ResourceDetailFact label="Data timestamp">
            {formatUtcTimestamp(backup.data_timestamp)}
          </ResourceDetailFact>
          {backup.availability_zone ? (
            <ResourceDetailFact label="Availability zone">
              {backup.availability_zone}
            </ResourceDetailFact>
          ) : null}
          <div className="col-span-full grid gap-3 border-t pt-3">
            <ResourceDetailFact label="Backup ID">
              <ResourceDetailId id={backup.id} label="Copy backup ID" />
            </ResourceDetailFact>
            <BackupSources
              scope={scope}
              volumeId={backup.volume_id}
              snapshotId={backup.snapshot_id}
              showVolumeFilter={showVolumeFilter}
            />
          </div>
        </dl>
      </DialogContent>
    </Dialog>
  );
}

function backupColumns(scope: BackupScope, showVolumeFilter: boolean): ColumnDef<Backup>[] {
  return [
    {
      id: "name",
      accessorFn: backupName,
      header: "Name",
      cell: ({ row }) => (
        <BackupDetails backup={row.original} scope={scope} showVolumeFilter={showVolumeFilter} />
      ),
      meta: { fieldType: "string", visible: true },
    },
    {
      accessorKey: "id",
      header: "ID",
      meta: { fieldType: "string", visible: true },
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => <BackupStatus status={row.original.status} />,
      meta: {
        fieldType: "string",
        visible: true,
        filterValue: ({ status }) => formatBackupStatus(status),
      },
    },
    {
      id: "mode",
      accessorFn: backupMode,
      header: "Mode",
      meta: { fieldType: "string", visible: true },
    },
    {
      accessorKey: "size",
      header: "Volume size",
      cell: ({ row }) => backupSize(row.original),
      meta: { fieldType: "number", visible: true },
    },
    {
      accessorKey: "created_at",
      header: "Age",
      meta: { fieldType: "date", dateDisplay: "age", visible: true },
    },
  ];
}

export function BackupsClient({
  regionId,
  projectId,
  volumeId,
}: {
  regionId?: string;
  projectId?: string;
  volumeId: string | null;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const scoped = Boolean(regionId && projectId);
  const columns = useMemo(
    () => backupColumns({ regionId, projectId }, volumeId === null),
    [regionId, projectId, volumeId],
  );
  const query = useQuery({
    queryKey: [regionId, projectId, "volume-backups", volumeId, cursor],
    queryFn: () =>
      listCinderBackupPage({ regionId, projectId }, cursor, volumeId),
    enabled: scoped,
    retry: false,
  });
  const quota = useQuery({
    ...projectQuotaQueryOptions(regionId, projectId, "storage"),
    retry: false,
  });
  const quotaState = quota.isPending
    ? "loading"
    : !quota.isError && quota.data?.status === "available"
      ? "available"
      : "unavailable";
  const page = !query.isError && query.data?.ok ? query.data.data : null;
  const error = !scoped
    ? "Select a project and region to view backups."
    : query.isError
      ? "Could not load volume backups. Try again shortly."
      : query.data && !query.data.ok
        ? query.data.error.message
        : null;
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));
  const canNext = Boolean(next && !cyclic && !query.isFetching);
  const pageNumber = history.length + 1;

  return (
    <section aria-label="Backup inventory" className="space-y-3">
      {scoped ? (
        <BackupQuotas metrics={quota.data?.metrics ?? []} state={quotaState} />
      ) : null}
      <DataTable
        compactLayout={layout}
        columns={columns}
        data={page?.backups ?? []}
        getRowId={({ id }) => id}
        resourceName="backup"
        emptyIcon={Archive}
        emptyMessage={
          error
            ? "Backups unavailable"
            : query.isPending
              ? "Loading backups"
              : volumeId && page?.backups.length === 0
                ? "No backups found for this volume"
                : undefined
        }
        emptyDetails={
          error
            ? { role: "alert", description: error }
            : query.isPending
              ? { role: "status" }
              : undefined
        }
        processServerPageLocally
        isRefetching={query.isFetching}
        refetch={
          scoped
            ? () => {
                void query.refetch();
                void quota.refetch();
              }
            : undefined
        }
        serverPageNavigation={
          next || history.length > 0 ? (
            <nav aria-label="Backup pages" className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                aria-label="Previous backup page"
                aria-disabled={pageNumber === 1}
                className="aria-disabled:opacity-50"
                onClick={() =>
                  setHistory((previous) =>
                    previous.length ? previous.slice(0, -1) : previous,
                  )
                }
              >
                <ChevronLeft aria-hidden />
                <span className="hidden sm:inline">Previous</span>
              </Button>
              <span
                className="min-w-8 whitespace-nowrap text-center text-sm tabular-nums"
                aria-live="polite"
              >
                <span className="sr-only">Page </span>
                {pageNumber}
              </span>
              <Button
                type="button"
                variant="ghost"
                aria-label="Next backup page"
                aria-disabled={!canNext}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (canNext && next)
                    setHistory((previous) =>
                      previous.includes(next) ? previous : [...previous, next],
                    );
                }}
              >
                <ChevronRight aria-hidden />
                <span className="hidden sm:inline">Next</span>
              </Button>
            </nav>
          ) : null
        }
      />
      {cyclic && (
        <p role="alert" className="text-sm text-muted-foreground">
          Cinder returned a repeated backup page. Use Previous or Refresh to
          review the inventory.
        </p>
      )}
    </section>
  );
}
