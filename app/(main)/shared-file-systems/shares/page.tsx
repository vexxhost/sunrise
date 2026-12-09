import { DataTableHydrationBoundary } from "@/components/DataTable/HydrationBoundary";
import { ShareActions } from "@/components/SharedFileSystem/ShareActions";
import { ShareViewNav } from "@/components/SharedFileSystem/ShareViewNav";
import {
  shareNetworksQueryOptions,
  sharesQueryOptions,
} from "@/hooks/queries/useManila";
import { isCreateActionRequested } from "@/lib/create-actions";
import {
  manilaRecycleBinSupport,
  manilaShareLocksSupport,
} from "@/lib/openstack/capabilities-server";
import { getSession } from "@/lib/session";
import { SharesClient } from "./SharesClient";

export default async function SharesPage({
  searchParams,
}: {
  searchParams: Promise<{ create?: string | string[] }>;
}) {
  const session = await getSession();
  const [recycleSupport, lockSupport] =
    session.projectId && session.regionId
      ? await Promise.all([
          manilaRecycleBinSupport(session.regionId),
          manilaShareLocksSupport(session.regionId),
        ])
      : [];
  const recycleBinAvailable = recycleSupport?.status === "supported";
  const createRequested = isCreateActionRequested(
    (await searchParams).create,
    "share",
  );

  return (
    <DataTableHydrationBoundary
      resourceName="share"
      actions={
        <ShareActions
          key={createRequested ? "create" : "idle"}
          initiallyOpen={createRequested}
          projectId={session.projectId}
          regionId={session.regionId}
        />
      }
      queries={[
        sharesQueryOptions(session.regionId, session.projectId),
        shareNetworksQueryOptions(session.regionId, session.projectId),
      ]}
    >
      {recycleBinAvailable ? <ShareViewNav current="shares" /> : null}
      <SharesClient
        projectId={session.projectId}
        regionId={session.regionId}
        recycleBinAvailable={recycleBinAvailable}
        locksAvailable={lockSupport?.status === "supported"}
      />
    </DataTableHydrationBoundary>
  );
}
