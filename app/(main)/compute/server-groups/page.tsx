import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { serverGroupsQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { ServerGroupsClient } from "./ServerGroupsClient";

export default async function Page() {
  const { projectId, regionId } = await getSession();
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const client = makeQueryClient();
  await client.fetchQuery(serverGroupsQueryOptions(scope));
  const { state, cacheIdentity } = dehydrateQueryClient(client);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <ServerGroupsClient scope={scope} />
    </QueryHydrationBoundary>
  );
}
