import { getSession } from '@/lib/session';
import { VolumesClient } from './VolumesClient';
import { DataTableHeader } from '@/components/DataTable/Header';
import { ResourceLink } from '@/components/resources/ResourceLink';
import { CinderInventorySearch } from '@/components/Volume/CinderInventorySearch';
import { VolumeActions } from '@/components/Volume/VolumeActions';
import { VolumeViewNav } from '@/components/Volume/VolumeViewNav';
import { isCreateActionRequested } from '@/lib/create-actions';
import { cinderVolumeFilters } from '@/lib/openstack/cinder-volume-filter';
import { volumeInventoryHref } from '@/lib/resource-detail-paths';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    create?: string | string[];
    name?: string | string[];
    status?: string | string[];
  }>;
}) {
  const { projectId, regionId } = await getSession();
  const { create, name, status } = await searchParams;
  const createRequested = isCreateActionRequested(create, 'volume');
  const parsed = cinderVolumeFilters.safeParse({
    name,
    status: status === 'all' ? null : status,
  });
  const filters = parsed.data;

  return (
    <>
      <DataTableHeader
        resourceName="volume"
        actions={(
          <VolumeActions
            key={createRequested ? 'create' : 'idle'}
            regionId={regionId}
            projectId={projectId}
            initiallyOpen={createRequested}
          />
        )}
      />
      <VolumeViewNav current="volumes" />
      {parsed.success && filters ? (
        <>
          <div className="mb-3 border-b pb-3">
            <CinderInventorySearch resource="volume" name={filters.name} status={filters.status} />
          </div>
          <VolumesClient
            key={JSON.stringify([regionId, projectId, filters])}
            regionId={regionId}
            projectId={projectId}
            filters={filters}
          />
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          <p role="alert">{parsed.error?.issues[0]?.path[0] === 'name' ? 'Invalid volume name.' : 'Invalid volume status.'}</p>
          <ResourceLink href={volumeInventoryHref()}>Clear filters</ResourceLink>
        </div>
      )}
    </>
  );
}
