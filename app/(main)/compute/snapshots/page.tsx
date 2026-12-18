import { getSession } from '@/lib/session';
import { SnapshotsClient, VolumeFilteredSnapshotsClient } from './SnapshotsClient';
import { snapshotsQueryOptions } from '@/hooks/queries/useVolumes';
import { DataTableHydrationBoundary } from '@/components/DataTable/HydrationBoundary';
import { DataTableHeader } from '@/components/DataTable/Header';
import { ResourceDetailId } from '@/components/resources/ResourceDetailSections';
import { ResourceLink } from '@/components/resources/ResourceLink';
import { SnapshotActions } from '@/components/Volume/SnapshotActions';
import { isCreateActionRequested } from '@/lib/create-actions';
import { cinderSourceVolumeId } from '@/lib/openstack/cinder-source-volume';
import { volumeSnapshotsHref } from '@/lib/resource-detail-paths';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ create?: string | string[]; volume?: string | string[] }>;
}) {
  const session = await getSession();
  const { create, volume } = await searchParams;
  const createRequested = isCreateActionRequested(create, 'snapshot');
  const source = cinderSourceVolumeId.nullable().safeParse(volume ?? null);
  const actions = (
    <SnapshotActions
      key={createRequested ? 'create' : 'idle'}
      regionId={session.regionId}
      projectId={session.projectId}
      initiallyOpen={createRequested}
    />
  );
  if (!source.success || source.data) {
    const volumeId = source.data;
    return (
      <>
        <DataTableHeader resourceName="snapshot" actions={volumeId ? actions : null} />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          {volumeId ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3">
              <span className="font-medium">Source volume</span>
              <ResourceDetailId id={volumeId} label="Copy source volume ID" />
            </div>
          ) : <p role="alert">Invalid source volume ID.</p>}
          <ResourceLink href={volumeSnapshotsHref()}>Clear source volume</ResourceLink>
        </div>
        {volumeId ? (
          <VolumeFilteredSnapshotsClient
            key={JSON.stringify([session.regionId, session.projectId, volumeId])}
            projectId={session.projectId}
            regionId={session.regionId}
            volumeId={volumeId}
          />
        ) : null}
      </>
    );
  }

  return (
    <DataTableHydrationBoundary
      resourceName="snapshot"
      actions={actions}
      queries={[snapshotsQueryOptions(session.regionId, session.projectId)]}
    >
      <SnapshotsClient
        regionId={session.regionId}
        projectId={session.projectId}
      />
    </DataTableHydrationBoundary>
  );
}
