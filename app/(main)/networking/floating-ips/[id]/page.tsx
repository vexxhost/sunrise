import { QueryHydrationBoundary } from "@/components/QueryHydrationBoundary";
import { ResourceLinkUnavailable } from "@/components/resources/ResourceLinkUnavailable";
import {
  floatingIpQueryOptions,
  floatingIpPortForwardingsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { isDesignateAvailable } from "@/lib/openstack/designate-server";
import { makeQueryClient } from "@/lib/query-client";
import { dehydrateQueryClient } from "@/lib/query-hydration";
import { getSession } from "@/lib/session";
import { FloatingIpDetailClient } from "./FloatingIpDetailClient";
import { fetchOpenStackResourceOrRecover } from "@/lib/resource-recovery-server";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { isOwnedNeutronAttachmentTarget } from "@/lib/openstack/neutron-attachment-navigation";
import {
  readResourceLinkScope,
  resourceLinkScopeIssue,
  type ResourceLinkScopeParams,
} from "@/lib/resource-link-scope";
import {
  discoverNetworkCapabilities,
  NEUTRON_DNS_INTEGRATION_EXTENSION,
  NEUTRON_FLOATING_IP_PORT_FORWARDING_DESCRIPTION_EXTENSION,
  NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION,
  NEUTRON_FLOATING_IP_PORT_FORWARDING_PORT_RANGES_EXTENSION,
  NEUTRON_QOS_FLOATING_IP_EXTENSION,
  NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
  NEUTRON_STANDARD_ATTRIBUTE_TAG_EXTENSION,
} from "@/lib/openstack/capabilities-server";

function FloatingIpLinkUnavailable({ message }: { message: string }) {
  return (
    <ResourceLinkUnavailable
      title="Floating IP unavailable"
      message={message}
      backHref="/networking/floating-ips"
      backLabel="Back to floating IPs"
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
  if (issue) return <FloatingIpLinkUnavailable message={issue} />;
  if (!session.projectId || !session.regionId) return null;
  const capabilitiesPromise = discoverNetworkCapabilities(session.regionId);
  const queryClient = makeQueryClient();
  const floatingIpQuery = floatingIpQueryOptions(
    session.regionId,
    session.projectId,
    id,
  );
  const floatingIp = await fetchOpenStackResourceOrRecover(
    queryClient.fetchQuery(floatingIpQuery),
    { kind: "floating-ip", id },
  );
  if (linkScope && !isOwnedNeutronAttachmentTarget(floatingIp, id, linkScope)) {
    return (
      <FloatingIpLinkUnavailable message="This floating IP is not available in the active project." />
    );
  }
  const capabilities = await capabilitiesPromise;
  const dnsIntegrationSupport = extensionSupport(
    capabilities,
    NEUTRON_DNS_INTEGRATION_EXTENSION,
    "Floating IP DNS records",
  );
  const qosSupport = extensionSupport(
    capabilities,
    NEUTRON_QOS_FLOATING_IP_EXTENSION,
    "Floating IP QoS policies",
  );
  const qosNetworkPolicySupport = extensionSupport(
    capabilities,
    NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION,
    "Inherited floating IP QoS policies",
  );
  const portForwardingSupport = extensionSupport(
    capabilities,
    NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION,
    "Floating IP port forwarding",
  );
  const portForwardingDescriptionSupport = extensionSupport(
    capabilities,
    NEUTRON_FLOATING_IP_PORT_FORWARDING_DESCRIPTION_EXTENSION,
    "Floating IP port forwarding descriptions",
  );
  const portForwardingRangeSupport = extensionSupport(
    capabilities,
    NEUTRON_FLOATING_IP_PORT_FORWARDING_PORT_RANGES_EXTENSION,
    "Floating IP port forwarding ranges",
  );
  const tagSupport = extensionSupport(
    capabilities,
    NEUTRON_STANDARD_ATTRIBUTE_TAG_EXTENSION,
    "Floating IP tags",
  );
  const owned = neutronResourceOwnedByProject(floatingIp, session.projectId);
  const [designateAvailable] = await Promise.all([
    owned && isDesignateAvailable(session),
    owned && portForwardingSupport.status !== "unsupported"
      ? queryClient.prefetchQuery(
          floatingIpPortForwardingsQueryOptions(
            session.regionId,
            session.projectId,
            id,
          ),
        )
      : null,
  ]);
  const { cacheIdentity, state } = dehydrateQueryClient(queryClient);
  return (
    <QueryHydrationBoundary key={cacheIdentity} state={state}>
      <FloatingIpDetailClient
        designateAvailable={designateAvailable}
        dnsIntegrationSupport={dnsIntegrationSupport}
        id={id}
        projectId={session.projectId}
        regionId={session.regionId}
        qosNetworkPolicySupport={qosNetworkPolicySupport}
        qosSupport={qosSupport}
        revisionChecksAvailable={
          capabilities.discoveryStatus === "available" &&
          capabilities.extensions?.includes(
            NEUTRON_REVISION_IF_MATCH_EXTENSION,
          ) === true
        }
        tagSupport={tagSupport}
        portForwardingDescriptionSupport={portForwardingDescriptionSupport}
        portForwardingRangeSupport={portForwardingRangeSupport}
        portForwardingSupport={portForwardingSupport}
      />
    </QueryHydrationBoundary>
  );
}
