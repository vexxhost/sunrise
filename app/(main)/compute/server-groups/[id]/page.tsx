import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { serverGroupQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { ServerGroupDetailClient } from "./ServerGroupDetailClient";
import { ResourceLinkUnavailable } from "@/components/resources/ResourceLinkUnavailable";
import { NOVA_SERVER_GROUPS_PATH } from "@/lib/openstack/nova-server-groups";
import { readResourceLinkScope, resourceLinkScopeIssue } from "@/lib/resource-link-scope";

export default async function Page({
  params,
  searchParams,
}: PageProps<"/compute/server-groups/[id]">) {
  const [{ id }, { projectId, regionId }, link] = await Promise.all([
    params,
    getSession(),
    searchParams,
  ]);
  const issue = resourceLinkScopeIssue(readResourceLinkScope(link), { projectId: projectId ?? "", regionId });
  if (issue) return (
    <ResourceLinkUnavailable
      title="Server group unavailable"
      message={issue}
      backHref={NOVA_SERVER_GROUPS_PATH}
      backLabel="Back to server groups"
    />
  );
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const client = makeQueryClient();
  await client.fetchQuery(serverGroupQueryOptions(scope, id));
  const { state, cacheIdentity } = dehydrateQueryClient(client);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <ServerGroupDetailClient scope={scope} id={id} />
    </QueryHydrationBoundary>
  );
}
