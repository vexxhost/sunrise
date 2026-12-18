import { MessageSquare } from "lucide-react";
import Link from "next/link";
import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { buttonVariants } from "@/components/ui/button";
import { cinderBackupStatusFilter, cinderBackupVolumeFilter } from "@/lib/openstack/cinder-backup-filter";
import { cinderMessageListHref, volumeBackupsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { BackupStatusFilter, BackupsClient } from "./BackupsClient";

export default async function BackupsPage({
  searchParams,
}: {
  searchParams: Promise<{ volume?: string | string[]; status?: string | string[] }>;
}) {
  const { regionId, projectId } = await getSession();
  const { volume, status } = await searchParams;
  const volumeFilter = cinderBackupVolumeFilter.safeParse(volume ?? null);
  const statusFilter = cinderBackupStatusFilter.safeParse(status ?? null);
  const volumeId = volumeFilter.data ?? null;
  const backupStatus = statusFilter.data ?? null;
  const invalidMessage = !volumeFilter.success ? "Invalid source volume ID."
    : !statusFilter.success ? "Invalid backup status."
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
          <ResourceLink href={volumeBackupsHref(volumeId, backupStatus)}>Clear filter</ResourceLink>
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-3 border-b pb-3 text-sm">
            <BackupStatusFilter volumeId={volumeId} status={backupStatus} />
            {volumeId ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">Source volume</span>
                <ResourceDetailId id={volumeId} label="Copy source volume ID" />
                <ResourceLink href={volumeBackupsHref(null, backupStatus)}>Clear filter</ResourceLink>
              </div>
            ) : null}
          </div>
          <BackupsClient
            key={JSON.stringify([regionId, projectId, volumeId, backupStatus])}
            projectId={projectId}
            regionId={regionId}
            volumeId={volumeId}
            status={backupStatus}
          />
        </>
      )}
    </ConfiguredService>
  );
}
