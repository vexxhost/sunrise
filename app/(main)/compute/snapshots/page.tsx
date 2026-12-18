import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { CinderInventorySearch } from "@/components/Volume/CinderInventorySearch";
import { SnapshotActions } from "@/components/Volume/SnapshotActions";
import { isCreateActionRequested } from "@/lib/create-actions";
import { cinderSnapshotFilters } from "@/lib/openstack/cinder-snapshot-filter";
import { volumeSnapshotsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { SnapshotsClient } from "./SnapshotsClient";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    create?: string | string[];
    volume?: string | string[];
    name?: string | string[];
    status?: string | string[];
  }>;
}) {
  const { projectId, regionId } = await getSession();
  const { create, volume, name, status } = await searchParams;
  const createRequested = isCreateActionRequested(create, "snapshot");
  const parsed = cinderSnapshotFilters.safeParse({
    volumeId: volume,
    name,
    status: status === "all" ? null : status,
  });
  if (!parsed.success) {
    const invalid = parsed.error.issues[0]?.path[0];
    return (
      <>
        <DataTableHeader resourceName="snapshot" actions={null} />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          <p role="alert">{invalid === "volumeId" ? "Invalid source volume ID."
            : invalid === "name" ? "Invalid snapshot name." : "Invalid snapshot status."}</p>
          <ResourceLink href={volumeSnapshotsHref()}>Clear filters</ResourceLink>
        </div>
      </>
    );
  }

  const filters = parsed.data;
  return (
    <>
      <DataTableHeader
        resourceName="snapshot"
        actions={(
          <SnapshotActions
            key={createRequested ? "create" : "idle"}
            regionId={regionId}
            projectId={projectId}
            initiallyOpen={createRequested}
          />
        )}
      />
      <div className="mb-3 space-y-3 border-b pb-3">
        <CinderInventorySearch
          resource="snapshot"
          name={filters.name}
          status={filters.status}
          sourceVolumeId={filters.volumeId}
        />
        {filters.volumeId ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-medium">Source volume</span>
            <ResourceDetailId id={filters.volumeId} label="Copy source volume ID" />
            <ResourceLink href={volumeSnapshotsHref(null, filters.status, filters.name)}>
              Clear source volume
            </ResourceLink>
          </div>
        ) : null}
      </div>
      <SnapshotsClient
        key={JSON.stringify([regionId, projectId, filters])}
        regionId={regionId}
        projectId={projectId}
        filters={filters}
      />
    </>
  );
}
