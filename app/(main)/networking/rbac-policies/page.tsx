import { MutationAlert } from "@/components/mutations/MutationAlert";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { neutronRbacInventoryQueryOptions } from "@/hooks/queries/useNetworks";
import { extensionSupport } from "@/lib/openstack/capabilities";
import {
  discoverNetworkCapabilities,
  NEUTRON_RBAC_POLICIES_EXTENSION,
} from "@/lib/openstack/capabilities-server";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { RbacPoliciesClient } from "./RbacPoliciesClient";

export default async function RbacPoliciesPage() {
  const { projectId, regionId } = await getSession();
  if (!projectId || !regionId) return null;

  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(
    capabilities,
    NEUTRON_RBAC_POLICIES_EXTENSION,
    "RBAC policies",
  );
  const queryClient = makeQueryClient();
  if (support.status !== "unsupported") {
    await queryClient.prefetchQuery(
      neutronRbacInventoryQueryOptions(regionId, projectId),
    );
  }
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">RBAC Policies</h1>
      {support.status === "unsupported" ? (
        <MutationAlert title="RBAC policies are unavailable" variant="info">
          {support.message}
        </MutationAlert>
      ) : (
        <QueryHydrationBoundary key={cacheIdentity} state={state}>
          <RbacPoliciesClient
            key={`${regionId}:${projectId}`}
            regionId={regionId}
            projectId={projectId}
          />
        </QueryHydrationBoundary>
      )}
    </div>
  );
}
