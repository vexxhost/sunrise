import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { ResourceLinkUnavailable } from "@/components/resources/ResourceLinkUnavailable";
import {
  networkQueryOptions,
  portQueryOptions,
} from "@/hooks/queries/useNetworks";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { PortDetailClient } from "./PortDetailClient";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { isOwnedNeutronAttachmentTarget } from "@/lib/openstack/neutron-attachment-navigation";
import {
  readResourceLinkScope,
  resourceLinkScopeIssue,
  type ResourceLinkScopeParams,
} from "@/lib/resource-link-scope";
import {
  discoverNetworkCapabilities,
  NEUTRON_ALLOWED_ADDRESS_PAIRS_EXTENSION,
  NEUTRON_ALLOWED_ADDRESS_PAIRS_REJECT_MULTICAST_EXTENSION,
  NEUTRON_DNS_DOMAIN_PORTS_EXTENSION,
  NEUTRON_DNS_INTEGRATION_EXTENSION,
  NEUTRON_EXTRA_DHCP_OPTIONS_EXTENSION,
  NEUTRON_PORT_BINDING_EXTENSION,
  NEUTRON_PORT_HARDWARE_OFFLOAD_TYPE_EXTENSION,
  NEUTRON_PORT_IP_ALLOCATION_EXTENSION,
  NEUTRON_PORT_MAC_ADDRESS_REGENERATE_EXTENSION,
  NEUTRON_PORT_NUMA_AFFINITY_POLICY_EXTENSION,
  NEUTRON_PORT_NUMA_AFFINITY_POLICY_SOCKET_EXTENSION,
  NEUTRON_PORT_RESOURCE_REQUEST_EXTENSION,
  NEUTRON_PORT_SECURITY_EXTENSION,
  NEUTRON_PORT_TRUSTED_VIF_EXTENSION,
  NEUTRON_QOS_EXTENSION,
  NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION,
  NEUTRON_SECURITY_GROUP_EXTENSION,
  NEUTRON_STANDARD_ATTRIBUTE_TAG_EXTENSION,
  NEUTRON_UPLINK_STATUS_PROPAGATION_EXTENSION,
  NEUTRON_UPLINK_STATUS_PROPAGATION_UPDATABLE_EXTENSION,
} from "@/lib/openstack/capabilities-server";

function PortLinkUnavailable({ message }: { message: string }) {
  return (
    <ResourceLinkUnavailable
      title="Port unavailable"
      message={message}
      backHref="/networking/ports"
      backLabel="Back to ports"
    />
  );
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ResourceLinkScopeParams>;
}) {
  const [{ id }, linkParams, session] = await Promise.all([
    params,
    searchParams,
    getSession(),
  ]);
  const linkScope = readResourceLinkScope(linkParams);
  const issue = resourceLinkScopeIssue(linkScope, {
    projectId: session.projectId ?? "",
    regionId: session.regionId,
  });
  if (issue) return <PortLinkUnavailable message={issue} />;
  if (!session.projectId || !session.regionId) return null;
  const capabilitiesPromise = discoverNetworkCapabilities(session.regionId);
  const queryClient = makeQueryClient();
  const portQuery = portQueryOptions(session.regionId, session.projectId, id);
  const port = await fetchOpenStackResourceOrRecover(
    queryClient.fetchQuery(portQuery),
    { kind: "port", id },
  );
  if (linkScope && !isOwnedNeutronAttachmentTarget(port, id, linkScope)) {
    return (
      <PortLinkUnavailable message="This port is not available in the active project." />
    );
  }
  const capabilities = await capabilitiesPromise;
  const securityGroupSupport = extensionSupport(
    capabilities,
    NEUTRON_SECURITY_GROUP_EXTENSION,
    "Security group assignment",
  );
  const allowedAddressPairsSupport = extensionSupport(
    capabilities,
    NEUTRON_ALLOWED_ADDRESS_PAIRS_EXTENSION,
    "Allowed address pairs",
  );
  const allowedAddressPairsRejectMulticastSupport = extensionSupport(
    capabilities,
    NEUTRON_ALLOWED_ADDRESS_PAIRS_REJECT_MULTICAST_EXTENSION,
    "Multicast allowed-address-pair rejection",
  );
  const dnsIntegrationSupport = extensionSupport(
    capabilities,
    NEUTRON_DNS_INTEGRATION_EXTENSION,
    "Port DNS names",
  );
  const dnsDomainPortsSupport = extensionSupport(
    capabilities,
    NEUTRON_DNS_DOMAIN_PORTS_EXTENSION,
    "Per-port DNS domains",
  );
  const extraDhcpOptionsSupport = extensionSupport(
    capabilities,
    NEUTRON_EXTRA_DHCP_OPTIONS_EXTENSION,
    "Extra DHCP options",
  );
  const portBindingSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_BINDING_EXTENSION,
    "Port vNIC types",
  );
  const hardwareOffloadSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_HARDWARE_OFFLOAD_TYPE_EXTENSION,
    "Port hardware offload",
  );
  const ipAllocationSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_IP_ALLOCATION_EXTENSION,
    "Port IP allocation state",
  );
  const portMacAddressRegenerationSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_MAC_ADDRESS_REGENERATE_EXTENSION,
    "Port MAC address regeneration",
  );
  const numaAffinitySupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_NUMA_AFFINITY_POLICY_EXTENSION,
    "Port NUMA affinity",
  );
  const numaSocketSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_NUMA_AFFINITY_POLICY_SOCKET_EXTENSION,
    "Socket-level port NUMA affinity",
  );
  const trustedVifSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_TRUSTED_VIF_EXTENSION,
    "Trusted virtual interfaces",
  );
  const resourceRequestSupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_RESOURCE_REQUEST_EXTENSION,
    "Port Placement requirements",
  );
  const qosSupport = extensionSupport(
    capabilities,
    NEUTRON_QOS_EXTENSION,
    "Port QoS policies",
  );
  const qosNetworkPolicySupport = extensionSupport(
    capabilities,
    NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION,
    "Inherited port QoS policies",
  );
  const uplinkStatusPropagationSupport = extensionSupport(
    capabilities,
    NEUTRON_UPLINK_STATUS_PROPAGATION_EXTENSION,
    "Port uplink-status propagation",
  );
  const uplinkStatusPropagationUpdateSupport = extensionSupport(
    capabilities,
    NEUTRON_UPLINK_STATUS_PROPAGATION_UPDATABLE_EXTENSION,
    "Updating port uplink-status propagation",
  );
  const tagSupport = extensionSupport(
    capabilities,
    NEUTRON_STANDARD_ATTRIBUTE_TAG_EXTENSION,
    "Port tags",
  );
  await queryClient.prefetchQuery(
    networkQueryOptions(session.regionId, session.projectId, port.network_id),
  );
  const portSecuritySupport = extensionSupport(
    capabilities,
    NEUTRON_PORT_SECURITY_EXTENSION,
    "Port security",
  );
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <PortDetailClient
        allowedAddressPairsSupport={allowedAddressPairsSupport}
        rejectMulticastAddressPairs={
          allowedAddressPairsRejectMulticastSupport.status === "supported"
        }
        dnsDomainPortsSupport={dnsDomainPortsSupport}
        dnsIntegrationSupport={dnsIntegrationSupport}
        extraDhcpOptionsSupport={extraDhcpOptionsSupport}
        hardwareOffloadSupport={hardwareOffloadSupport}
        id={id}
        ipAllocationSupport={ipAllocationSupport}
        numaAffinitySupport={numaAffinitySupport}
        numaSocketSupport={numaSocketSupport}
        projectId={session.projectId}
        regionId={session.regionId}
        portSecuritySupport={portSecuritySupport}
        portBindingSupport={portBindingSupport}
        portMacAddressRegenerationSupport={portMacAddressRegenerationSupport}
        qosNetworkPolicySupport={qosNetworkPolicySupport}
        qosSupport={qosSupport}
        resourceRequestSupport={resourceRequestSupport}
        securityGroupSupport={securityGroupSupport}
        tagSupport={tagSupport}
        trustedVifSupport={trustedVifSupport}
        uplinkStatusPropagationSupport={uplinkStatusPropagationSupport}
        uplinkStatusPropagationUpdateSupport={
          uplinkStatusPropagationUpdateSupport
        }
      />
    </QueryHydrationBoundary>
  );
}
