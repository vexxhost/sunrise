import { getSession } from "@/lib/session";
import { z } from "zod";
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
      bootSnapshot?: string | string[];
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
  const bootSnapshot = createRequested
    ? z.uuid().toLowerCase().safeParse(params.bootSnapshot).data
    : undefined;
  const pendingDeletionIds = (Array.isArray(deleting) ? deleting : [deleting])
    .filter((id): id is string => Boolean(id))
    .slice(0, 32);

  return (
    <DataTableHydrationBoundary
      resourceName="instance"
      actions={
        <InstanceActions
          key={`${session.regionId}:${session.projectId}:${createRequested ? (bootSnapshot ?? "create") : "idle"}`}
          regionId={session.regionId}
          projectId={session.projectId}
          initiallyOpen={createRequested}
          initialSnapshotId={bootSnapshot}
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
        key={`${session.regionId}:${session.projectId}`}
        regionId={session.regionId}
        projectId={session.projectId}
        initialPendingDeletionIds={pendingDeletionIds}
        tagFilter={tagFilter}
        tagFilterError={tagFilterError}
      />
    </DataTableHydrationBoundary>
  );
}
