import { getSession } from "@/lib/session";
import { InstanceDetailClient } from "./InstanceDetailClient";
import { PrefetchHydrationBoundary } from "@/components/PrefetchHydrationBoundary";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { makeQueryClient } from "@/lib/query-client";
import type { InstanceDetailTab } from "./tabs";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";

interface InstanceDetailPageProps {
  id: string;
  activeTab: InstanceDetailTab;
}

export async function InstanceDetailPage({
  id,
  activeTab,
}: InstanceDetailPageProps) {
  const session = await getSession();
  const { regionId, projectId } = session;
  const queryClient = makeQueryClient();
  const serverQuery = serverQueryOptions(regionId, projectId, id);
  await fetchOpenStackResourceOrRecover(queryClient.fetchQuery(serverQuery), {
    kind: "instance",
    id,
  });
  return (
    <PrefetchHydrationBoundary queries={[serverQuery]} queryClient={queryClient}>
      <InstanceDetailClient
        key={`${regionId}:${projectId}:${id}`}
        serverId={id}
        regionId={regionId}
        projectId={projectId}
        activeTab={activeTab}
      />
    </PrefetchHydrationBoundary>
  );
}
