import { MutationAlert } from "@/components/mutations/MutationAlert";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { qosPoliciesQueryOptions } from "@/hooks/queries/useNetworks";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { discoverNetworkCapabilities, NEUTRON_QOS_EXTENSION } from "@/lib/openstack/capabilities-server";
import { hasNeutronQosManagementRole } from "@/lib/openstack/neutron-access";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { QosPoliciesClient } from "./QosPoliciesClient";

export default async function QosPoliciesPage() {
  const { projectId, regionId, keystoneProjectRoles } = await getSession();
  if (!projectId || !regionId) return null;
  const support = extensionSupport(
    await discoverNetworkCapabilities(regionId),
    NEUTRON_QOS_EXTENSION,
    "QoS policies",
  );
  const queryClient = makeQueryClient();
  if (support.status !== "unsupported")
    await queryClient.prefetchQuery(qosPoliciesQueryOptions(regionId, projectId));
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);

  return (
    <div className="space-y-5">
      {support.status === "unsupported" ? (
        <>
          <h1 className="text-2xl font-semibold">QoS Policies</h1>
          <MutationAlert title="QoS policies are unavailable" variant="info">
            {support.message}
          </MutationAlert>
        </>
      ) : (
        <QueryHydrationBoundary key={cacheIdentity} state={state}>
          <QosPoliciesClient
            key={`${regionId}:${projectId}`}
            scope={{ regionId, projectId }}
            canCreate={support.status === "supported" && hasNeutronQosManagementRole(keystoneProjectRoles)}
          />
        </QueryHydrationBoundary>
      )}
    </div>
  );
}
