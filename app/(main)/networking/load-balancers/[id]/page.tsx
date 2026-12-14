import { PrefetchHydrationBoundary } from "@/components/PrefetchHydrationBoundary";
import { loadBalancerDetailsQueryOptions } from "@/hooks/queries/useLoadBalancers";
import { loadCloudContext } from "@/lib/cloud-context";
import { microversionSupport } from "@/lib/openstack/capabilities";
import {
  discoverLoadBalancerCapabilities,
  discoverNetworkCapabilities,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
  OCTAVIA_TAGS_MICROVERSION,
} from "@/lib/openstack/capabilities-server";
import { makeQueryClient } from "@/lib/query-client";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import { LoadBalancerDetailClient } from "./LoadBalancerDetailClient";

export default async function LoadBalancerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { snapshot } = await loadCloudContext();
  const regionId = snapshot.region.id ?? undefined;
  const projectId = snapshot.project.id ?? undefined;
  if (!regionId || !projectId) return null;
  const neutronAvailable = snapshot.destinations.some(
    ({ id: destinationId, status }) =>
      destinationId === "networking.networks" && status !== "unavailable",
  );
  const designateAvailable = snapshot.services.some(
    ({ id: serviceId, status }) =>
      serviceId === "dns" && status === "available",
  );
  const [capabilities, neutronCapabilities] = await Promise.all([
    discoverLoadBalancerCapabilities(regionId),
    neutronAvailable ? discoverNetworkCapabilities(regionId) : null,
  ]);
  const tagSupport = microversionSupport(
    capabilities,
    OCTAVIA_TAGS_MICROVERSION,
    "Load balancer tags",
  );
  const queryClient = makeQueryClient();
  const query = loadBalancerDetailsQueryOptions(regionId, projectId, id);

  await fetchOpenStackResourceOrRecover(queryClient.fetchQuery(query), {
    kind: "load-balancer",
    id,
  });

  return (
    <PrefetchHydrationBoundary queries={[query]} queryClient={queryClient}>
      <LoadBalancerDetailClient
        id={id}
        key={`${regionId}:${projectId}:${id}`}
        octaviaCapabilities={capabilities}
        neutronAvailable={neutronAvailable}
        designateAvailable={designateAvailable}
        neutronRevisionPreconditions={
          neutronCapabilities?.discoveryStatus === "available" &&
          Boolean(
            neutronCapabilities.extensions?.includes(
              NEUTRON_REVISION_IF_MATCH_EXTENSION,
            ),
          )
        }
        projectId={projectId}
        regionId={regionId}
        tagSupport={tagSupport}
      />
    </PrefetchHydrationBoundary>
  );
}
