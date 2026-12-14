import { MutationAlert } from "@/components/mutations/MutationAlert";
import { CreateNeutronRbacGrant } from "@/components/Network/CreateNeutronRbacGrant";
import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { neutronRbacInventoryQueryOptions } from "@/hooks/queries/useNetworks";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { neutronAddressGroupRbacSupported } from "@/lib/openstack/neutron-address-group-rbac-support";
import { neutronAddressScopeRbacSupported, neutronSubnetPoolRbacSupported } from "@/lib/openstack/neutron-ipam-rbac-support";
import { neutronSecurityGroupRbacSupported } from "@/lib/openstack/neutron-security-group-rbac-support";
import { neutronQosRbacSupported } from "@/lib/openstack/neutron-qos-rbac-support";
import type { NeutronGrantResource } from "@/lib/openstack/neutron-rbac-inventory";
import {
  hasNeutronAdministratorRole,
  hasNeutronNetworkSharingRole,
} from "@/lib/openstack/neutron-access";
import {
  discoverNetworkCapabilities,
  NEUTRON_EXTERNAL_NETWORK_EXTENSION,
  NEUTRON_RBAC_POLICIES_EXTENSION,
} from "@/lib/openstack/capabilities-server";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { RbacPoliciesClient } from "./RbacPoliciesClient";

export default async function RbacPoliciesPage() {
  const { projectId, regionId, keystoneProjectRoles } = await getSession();
  if (!projectId || !regionId) return null;

  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(
    capabilities,
    NEUTRON_RBAC_POLICIES_EXTENSION,
    "RBAC policies",
  );
  const gatewaySupported =
    extensionSupport(
      capabilities,
      NEUTRON_EXTERNAL_NETWORK_EXTENSION,
      "External networks",
    ).status === "supported";
  const queryClient = makeQueryClient();
  const scope = { projectId, regionId };
  const [addressGroupSharingSupported, subnetPoolSharingSupported] = await Promise.all([
    neutronAddressGroupRbacSupported(scope, capabilities),
    neutronSubnetPoolRbacSupported(scope, capabilities),
  ]);
  const supportedResources: NeutronGrantResource[] = ["network"];
  if (addressGroupSharingSupported) supportedResources.push("address_group");
  if (neutronSecurityGroupRbacSupported(capabilities)) supportedResources.push("security_group");
  if (neutronQosRbacSupported(capabilities)) supportedResources.push("qos_policy");
  if (neutronAddressScopeRbacSupported(capabilities)) supportedResources.push("address_scope");
  if (subnetPoolSharingSupported) supportedResources.push("subnetpool");
  if (support.status !== "unsupported") {
    await queryClient.prefetchQuery(
      neutronRbacInventoryQueryOptions(regionId, projectId),
    );
  }
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  const headingId = "rbac-policies-heading";

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id={headingId} tabIndex={-1} className="text-2xl font-semibold">RBAC Policies</h1>
        {support.status === "supported" &&
        hasNeutronNetworkSharingRole(keystoneProjectRoles) ? (
          <CreateNeutronRbacGrant
            key={`${regionId}:${projectId}`}
            supportedResources={supportedResources}
            scope={scope}
            canGrantGateway={
              gatewaySupported &&
              hasNeutronAdministratorRole(keystoneProjectRoles)
            }
          />
        ) : null}
      </header>
      {support.status === "unsupported" ? (
        <MutationAlert title="RBAC policies are unavailable" variant="info">
          {support.message}
        </MutationAlert>
      ) : (
        <QueryHydrationBoundary key={cacheIdentity} state={state}>
          <RbacPoliciesClient
            key={`${regionId}:${projectId}`}
            headingId={headingId}
            supportedResources={supportedResources}
            regionId={regionId}
            projectId={projectId}
          />
        </QueryHydrationBoundary>
      )}
    </div>
  );
}
