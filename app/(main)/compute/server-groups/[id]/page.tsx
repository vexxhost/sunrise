import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { serverGroupQueryOptions } from "../queries";
import { ServerGroupDetailClient } from "./ServerGroupDetailClient";

export default async function Page({
  params,
}: PageProps<"/compute/server-groups/[id]">) {
  const [{ id }, { projectId, regionId }] = await Promise.all([
    params,
    getSession(),
  ]);
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const client = makeQueryClient();
  await client.prefetchQuery(serverGroupQueryOptions(scope, id));
  const { state, cacheIdentity } = dehydrateQueryClient(client);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <ServerGroupDetailClient scope={scope} id={id} />
    </QueryHydrationBoundary>
  );
}
