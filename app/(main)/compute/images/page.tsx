import { getSession } from '@/lib/session';
import { ImagesClient } from './ImagesClient';
import { imageCatalogQueryOptions } from '@/hooks/queries/useImages';
import { DataTableHydrationBoundary } from '@/components/DataTable/HydrationBoundary';
import { ImageActions } from '@/components/Image/ImageActions';
import { ImageViewNav } from '@/components/Image/ImageViewNav';
import { isCreateActionRequested } from '@/lib/create-actions';
import {
  GLANCE_IMAGE_OWNERSHIP_PARAM,
  GLANCE_IMAGE_OWNERSHIP_PROJECT,
} from '@/lib/openstack/glance-image-catalog';
import {
  parseGlanceTagFilterSearchParams,
  type GlanceTagFilterSearchParams,
} from '@/lib/openstack/glance-tag-filters';

type ImageSearchParams = GlanceTagFilterSearchParams & {
  create?: string | string[];
  [GLANCE_IMAGE_OWNERSHIP_PARAM]?: string | string[];
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<ImageSearchParams>;
}) {
  const session = await getSession();
  const pageSearchParams = await searchParams;
  const createRequested = isCreateActionRequested(
    pageSearchParams.create,
    'image',
  );
  const parsedTagFilter = parseGlanceTagFilterSearchParams(pageSearchParams);
  const ownedByProject =
    pageSearchParams[GLANCE_IMAGE_OWNERSHIP_PARAM] === GLANCE_IMAGE_OWNERSHIP_PROJECT;

  return (
    <DataTableHydrationBoundary
      resourceName="image"
      actions={
        <ImageActions
          key={JSON.stringify([session.regionId, session.projectId, createRequested])}
          regionId={session.regionId}
          projectId={session.projectId}
          initiallyOpen={createRequested}
        />
      }
      queries={[
        imageCatalogQueryOptions(
          session.regionId,
          session.projectId,
          { tagFilter: parsedTagFilter.filter, ownedByProject },
        ),
      ]}
    >
      <ImageViewNav current="images" />
      <ImagesClient
        regionId={session.regionId}
        projectId={session.projectId}
        tagFilter={parsedTagFilter.filter}
        tagFilterError={parsedTagFilter.error}
        ownedByProject={ownedByProject}
      />
    </DataTableHydrationBoundary>
  );
}
