import { ResourceLinkUnavailable } from "@/components/resources/ResourceLinkUnavailable";
import { getSession } from "@/lib/session";
import { InstanceDetailClient } from "./InstanceDetailClient";
import { PrefetchHydrationBoundary } from "@/components/PrefetchHydrationBoundary";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { makeQueryClient } from "@/lib/query-client";
import type {
  InstanceDetailTab,
  InstanceLinkScope,
} from "@/lib/openstack/nova-instance-navigation";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import {
  mutationScopeError,
  normalizeMutationProjectId,
} from "@/lib/mutations";

interface InstanceDetailPageProps {
  id: string;
  activeTab: InstanceDetailTab;
  linkScope?: InstanceLinkScope | null;
}

function InstanceLinkUnavailable({ message }: { message: string }) {
  return (
    <ResourceLinkUnavailable
      title="Instance unavailable"
      message={message}
      backHref="/compute/instances"
      backLabel="Back to instances"
    />
  );
}

export async function InstanceDetailPage({
  id,
  activeTab,
  linkScope,
}: InstanceDetailPageProps) {
  if (linkScope === null)
    return <InstanceLinkUnavailable message="This instance link is invalid." />;
  const session = await getSession();
  const { regionId, projectId } = session;
  if (
    linkScope &&
    mutationScopeError({ projectId: projectId ?? "", regionId }, linkScope)
  ) {
    return (
      <InstanceLinkUnavailable message="This instance link belongs to a different project or region." />
    );
  }
  const queryClient = makeQueryClient();
  const serverQuery = serverQueryOptions(regionId, projectId, id);
  const server = await fetchOpenStackResourceOrRecover(
    queryClient.fetchQuery(serverQuery),
    {
      kind: "instance",
      id,
    },
  );
  if (
    linkScope &&
    (typeof server.id !== "string" ||
      server.id.toLowerCase() !== id.toLowerCase() ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(linkScope.projectId))
  ) {
    return (
      <InstanceLinkUnavailable message="This instance is not available in the active project." />
    );
  }
  return (
    <PrefetchHydrationBoundary
      queries={[serverQuery]}
      queryClient={queryClient}
    >
      <InstanceDetailClient
        key={`${regionId}:${projectId}:${id}`}
        serverId={id}
        regionId={regionId}
        projectId={projectId}
        activeTab={activeTab}
        linkScope={linkScope}
      />
    </PrefetchHydrationBoundary>
  );
}
