import { getSession } from "@/lib/session";
import { InstancesClient } from "./InstancesClient";
import {
  flavorsQueryOptions,
  instanceListQueryOptions,
} from "@/hooks/queries/useServers";
import { volumesQueryOptions } from "@/hooks/queries/useVolumes";
import { imagesQueryOptions } from "@/hooks/queries/useImages";
import { DataTableHydrationBoundary } from "@/components/DataTable/HydrationBoundary";
import { InstanceActions } from "@/components/Instance/InstanceActions";
import { isCreateActionRequested } from "@/lib/create-actions";
import {
  parseNovaTagFilterSearchParams,
  type NovaTagFilterSearchParams,
} from "@/lib/openstack/nova-tag-filters";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<
    NovaTagFilterSearchParams & {
      create?: string | string[];
      deleting?: string | string[];
    }
  >;
}) {
  const session = await getSession();
  const params = await searchParams;
  const { filter: tagFilter, error: tagFilterError } =
    parseNovaTagFilterSearchParams(params);
  const deleting = params.deleting;
  const createRequested = isCreateActionRequested(params.create, "instance");
  const pendingDeletionIds = (Array.isArray(deleting) ? deleting : [deleting])
    .filter((id): id is string => Boolean(id))
    .slice(0, 32);

  return (
    <DataTableHydrationBoundary
      resourceName="instance"
      actions={
        <InstanceActions
          key={createRequested ? "create" : "idle"}
          regionId={session.regionId}
          projectId={session.projectId}
          initiallyOpen={createRequested}
        />
      }
      queries={[
        instanceListQueryOptions(
          session.regionId,
          session.projectId,
          tagFilter,
        ),
        volumesQueryOptions(session.regionId, session.projectId),
        imagesQueryOptions(session.regionId, session.projectId),
        flavorsQueryOptions(session.regionId, session.projectId),
      ]}
    >
      <InstancesClient
        regionId={session.regionId}
        projectId={session.projectId}
        initialPendingDeletionIds={pendingDeletionIds}
        tagFilter={tagFilter}
        tagFilterError={tagFilterError}
      />
    </DataTableHydrationBoundary>
  );
}
