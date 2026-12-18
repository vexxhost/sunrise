import { MessageSquare, Search } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cinderBackupStatusFilter,
  cinderBackupVolumeFilter,
} from "@/lib/openstack/cinder-backup-filter";
import { cinderResourceNameFilter, MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { cinderMessageListHref, volumeBackupsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { BackupStatusFilter, BackupsClient } from "./BackupsClient";

export default async function BackupsPage({
  searchParams,
}: {
  searchParams: Promise<{
    volume?: string | string[];
    status?: string | string[];
    name?: string | string[];
  }>;
}) {
  const { regionId, projectId } = await getSession();
  const { volume, status, name } = await searchParams;
  const volumeFilter = cinderBackupVolumeFilter.safeParse(volume ?? null);
  const statusFilter = cinderBackupStatusFilter.safeParse(status ?? null);
  const nameFilter = cinderResourceNameFilter.safeParse(name ?? null);
  const volumeId = volumeFilter.data ?? null;
  const backupStatus = statusFilter.data ?? null;
  const backupName = nameFilter.data ?? null;
  const invalidMessage = !volumeFilter.success ? "Invalid source volume ID."
    : !statusFilter.success ? "Invalid backup status."
    : !nameFilter.success ? "Invalid backup name."
    : null;
  return (
    <ConfiguredService id="volume">
      <DataTableHeader
        resourceName="backup"
        actions={(
          <Link
            href={cinderMessageListHref(undefined, "VOLUME_BACKUP")}
            prefetch={false}
            className={buttonVariants({ variant: "outline" })}
          >
            <MessageSquare aria-hidden />
            Backup messages
          </Link>
        )}
      />
      {invalidMessage ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          <p role="alert">{invalidMessage}</p>
          <ResourceLink href={volumeBackupsHref(volumeId, backupStatus, backupName)}>Clear filter</ResourceLink>
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-3 border-b pb-3 text-sm">
            <Form
              key={backupName ?? ""}
              action={volumeBackupsHref()}
              aria-label="Search backups by name"
              role="search"
              className="flex min-w-0 flex-wrap items-end gap-2"
            >
              {volumeId ? <input type="hidden" name="volume" value={volumeId} /> : null}
              {backupStatus ? <input type="hidden" name="status" value={backupStatus} /> : null}
              <div className="grid w-full gap-1.5 sm:w-64">
                <Label htmlFor="backup-name-filter">Backup name</Label>
                <Input
                  type="search"
                  id="backup-name-filter"
                  name="name"
                  defaultValue={backupName ?? ""}
                  placeholder="Exact name"
                  maxLength={MAX_CINDER_RESOURCE_NAME}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <Button type="submit" variant="outline"><Search aria-hidden /> Search</Button>
              {backupName ? (
                <ResourceLink
                  href={volumeBackupsHref(volumeId, backupStatus)}
                  className="inline-flex min-h-9 items-center px-2"
                >
                  Clear name
                </ResourceLink>
              ) : null}
            </Form>
            <BackupStatusFilter volumeId={volumeId} status={backupStatus} nameFilter={backupName} />
            {volumeId ? (
              <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">Source volume</span>
                <ResourceDetailId id={volumeId} label="Copy source volume ID" />
                <ResourceLink href={volumeBackupsHref(null, backupStatus, backupName)}>Clear source volume</ResourceLink>
              </div>
            ) : null}
          </div>
          <BackupsClient
            key={JSON.stringify([regionId, projectId, volumeId, backupStatus, backupName])}
            projectId={projectId}
            regionId={regionId}
            volumeId={volumeId}
            status={backupStatus}
            nameFilter={backupName}
          />
        </>
      )}
    </ConfiguredService>
  );
}
