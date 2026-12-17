import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ConfiguredService } from "@/components/services/ServiceGuards";
import { cinderBackupVolumeFilter } from "@/lib/openstack/cinder-backup-filter";
import { volumeBackupsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { BackupsClient } from "./BackupsClient";

export default async function BackupsPage({
  searchParams,
}: {
  searchParams: Promise<{ volume?: string | string[] }>;
}) {
  const { regionId, projectId } = await getSession();
  const filter = cinderBackupVolumeFilter.safeParse(
    (await searchParams).volume ?? null,
  );
  const volumeId = filter.data ?? null;
  return (
    <ConfiguredService id="volume">
      <DataTableHeader resourceName="backup" actions={null} />
      {volumeId || !filter.success ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          {volumeId ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3">
              <span className="font-medium">Source volume</span>
              <ResourceDetailId id={volumeId} label="Copy source volume ID" />
            </div>
          ) : (
            <p role="alert">Invalid source volume ID.</p>
          )}
          <ResourceLink href={volumeBackupsHref()}>Clear filter</ResourceLink>
        </div>
      ) : null}
      {filter.success ? (
        <BackupsClient
          key={JSON.stringify([regionId, projectId, volumeId])}
          projectId={projectId}
          regionId={regionId}
          volumeId={volumeId}
        />
      ) : null}
    </ConfiguredService>
  );
}
