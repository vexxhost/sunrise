import { MutationAlert } from "@/components/mutations/MutationAlert";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { addressScopeChoicesQueryOptions } from "@/hooks/queries/useNetworks";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION } from "@/lib/openstack/capabilities-server";
import { hasNeutronNetworkSharingRole } from "@/lib/openstack/neutron-access";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { AddressScopesClient } from "./AddressScopesClient";

export default async function AddressScopesPage() {
  const { projectId, regionId, keystoneProjectRoles } = await getSession();
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const support = extensionSupport(await discoverNetworkCapabilities(regionId), NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes");
  if (support.status !== "supported") return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Address Scopes</h1>
      <MutationAlert title="Address scopes are unavailable" variant="info">{support.message}</MutationAlert>
    </div>
  );
  const queryClient = makeQueryClient();
  await queryClient.prefetchQuery(addressScopeChoicesQueryOptions(scope));
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <AddressScopesClient key={`${regionId}:${projectId}`} scope={scope} canCreate={hasNeutronNetworkSharingRole(keystoneProjectRoles)} />
    </QueryHydrationBoundary>
  );
}
