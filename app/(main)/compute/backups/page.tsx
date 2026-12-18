import { MessageSquare } from "lucide-react";
import Link from "next/link";
import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { buttonVariants } from "@/components/ui/button";
import { CinderInventorySearch } from "@/components/Volume/CinderInventorySearch";
import {
  cinderBackupStatusFilter,
  cinderBackupVolumeFilter,
} from "@/lib/openstack/cinder-backup-filter";
import { cinderResourceNameFilter } from "@/lib/openstack/cinder-resource-name";
import { cinderMessageListHref, volumeBackupsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { BackupsClient } from "./BackupsClient";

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
  const statusFilter = cinderBackupStatusFilter.safeParse(status === "all" ? null : status ?? null);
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
          <CinderInventorySearch
            resource="backup"
            name={backupName}
            status={backupStatus}
            sourceVolumeId={volumeId}
          />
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
