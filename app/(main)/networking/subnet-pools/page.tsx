import { MutationAlert } from "@/components/mutations/MutationAlert";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { subnetPoolsQueryOptions } from "@/hooks/queries/useNetworks";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, NEUTRON_SUBNET_ALLOCATION_EXTENSION } from "@/lib/openstack/capabilities-server";
import { hasNeutronNetworkSharingRole } from "@/lib/openstack/neutron-access";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { SubnetPoolsClient } from "./SubnetPoolsClient";

export default async function SubnetPoolsPage() {
  const { projectId, regionId, keystoneProjectRoles } = await getSession();
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  if (support.status !== "supported") return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Subnet Pools</h1>
      <MutationAlert title="Subnet pools are unavailable" variant="info">{support.message}</MutationAlert>
    </div>
  );

  const queryClient = makeQueryClient();
  await queryClient.prefetchQuery(subnetPoolsQueryOptions(scope));
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <SubnetPoolsClient key={`${regionId}:${projectId}`} scope={scope}
        canCreate={hasNeutronNetworkSharingRole(keystoneProjectRoles)}
        addressScopesSupported={extensionSupport(capabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes").status === "supported"} />
    </QueryHydrationBoundary>
  );
}
