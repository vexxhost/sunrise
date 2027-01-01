"use client";
import type { ReactNode } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Globe2 } from "lucide-react";
import { FloatingIpDetailActions } from "@/components/Network/FloatingIpDetailActions";
import {
  FloatingIpDnsSection,
  useFloatingIpDns,
} from "@/components/Network/FloatingIpDnsSection";
import { FloatingIpPortForwardingSection } from "@/components/Network/FloatingIpPortForwardingSection";
import { FloatingIpReverseDnsSection } from "@/components/Network/FloatingIpReverseDnsSection";
import { NeutronResourceTagsSection } from "@/components/Network/NeutronResourceTagsSection";
import { QosPolicyLink } from "@/components/Network/QosPolicySelect";
import { Badge } from "@/components/ui/badge";
import {
  floatingIpQueryOptions,
  floatingIpPortForwardingsQueryOptions,
  qosPoliciesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { floatingIpAllocationRecordName } from "@/lib/openstack/floating-ip-dns";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { listNeutronPortReferences } from "@/lib/openstack/nova-network-catalog-actions";
import { neutronPortReferenceIds } from "@/lib/openstack/neutron-port-references";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { neutronAttachmentHref } from "@/lib/openstack/neutron-attachment-navigation";

export function FloatingIpDetailClient({
  designateAvailable,
  dnsIntegrationSupport,
  id,
  projectId,
  qosNetworkPolicySupport,
  qosSupport,
  revisionChecksAvailable,
  tagSupport,
  portForwardingDescriptionSupport,
  portForwardingRangeSupport,
  portForwardingSupport,
  regionId,
}: {
  designateAvailable: boolean;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  id: string;
  projectId: string;
  qosNetworkPolicySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  revisionChecksAvailable: boolean;
  tagSupport: OpenStackFeatureSupport;
  portForwardingDescriptionSupport: OpenStackFeatureSupport;
  portForwardingRangeSupport: OpenStackFeatureSupport;
  portForwardingSupport: OpenStackFeatureSupport;
  regionId: string;
}) {
  const floatingIp = useSuspenseQuery(
    floatingIpQueryOptions(regionId, projectId, id),
  );
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled:
      qosSupport.status !== "unsupported" ||
      qosNetworkPolicySupport.status !== "unsupported" ||
      Boolean(floatingIp.data.qos_policy_id) ||
      Boolean(floatingIp.data.qos_network_policy_id),
  });
  const owned = neutronResourceOwnedByProject(floatingIp.data, projectId);
  const dnsScope = { regionId, projectId };
  const address = floatingIp.data.floating_ip_address;
  const { dns_name: dnsName, dns_domain: dnsDomain } = floatingIp.data;
  const dns = useFloatingIpDns(dnsScope, address, owned && designateAvailable);
  const dnsReleaseWarning = !dns.available
    ? undefined
    : dns.query.isError
      ? "Could not check for matching DNS records. Releasing this address does not remove manually created records."
      : dns.query.data?.recordsets.length
        ? "DNS records match this address. Manually created records are not removed when the address is released."
        : dns.query.isFetching
          ? "Checking for matching DNS records. Manually created records are not removed when the address is released."
          : "Releasing this address does not remove manually created DNS records.";
  const portForwardings = useQuery({
    ...floatingIpPortForwardingsQueryOptions(regionId, projectId, id),
    enabled: owned && portForwardingSupport.status !== "unsupported",
  });
  const portIds = owned
    ? neutronPortReferenceIds(
        floatingIp.data.port_id,
        portForwardingSupport.status !== "unsupported" && portForwardings.isSuccess
          ? portForwardings.data.map((rule) => rule.internal_port_id)
          : [],
      )
    : [];
  const references = useQuery({
    queryKey: [regionId, projectId, "port-references", portIds],
    queryFn: () => listNeutronPortReferences(dnsScope, portIds),
    enabled: portIds.length > 0,
    retry: false,
  });
  const ports = references.isSuccess ? references.data : [];
  const associatedPort = ports.find(
    (port) => port.id === floatingIp.data.port_id?.toLowerCase(),
  );
  const associatedPortHref = associatedPort
    ? neutronAttachmentHref("port", associatedPort.id, dnsScope)
    : undefined;
  const rows: Array<[string, ReactNode]> = [
    ["ID", floatingIp.data.id],
    ["Status", floatingIp.data.status],
    ["Description", floatingIp.data.description || "None"],
    ...(qosSupport.status !== "unsupported" || floatingIp.data.qos_policy_id
      ? ([
          [
            "Direct QoS policy",
            <QosPolicyLink key="direct-qos" policies={qosPolicies.data ?? []} policyId={floatingIp.data.qos_policy_id} />,
          ],
        ] as Array<[string, ReactNode]>)
      : []),
    ...(qosNetworkPolicySupport.status !== "unsupported" ||
    floatingIp.data.qos_network_policy_id
      ? ([
          [
            "Network QoS policy",
            <QosPolicyLink
              key="network-qos"
              policies={qosPolicies.data ?? []}
              policyId={floatingIp.data.qos_network_policy_id}
              overriddenBy={floatingIp.data.qos_policy_id}
            />,
          ],
        ] as Array<[string, ReactNode]>)
      : []),
    ...(dnsIntegrationSupport.status !== "unsupported" ||
    floatingIp.data.dns_name ||
    floatingIp.data.dns_domain
      ? ([
          ["Allocation DNS name", dnsName || "None"],
          ["Allocation DNS domain", dnsDomain || "None"],
        ] as Array<[string, ReactNode]>)
      : []),
    [
      "Fixed IP",
      floatingIp.data.fixed_ip_address ||
        (floatingIp.data.port_id ? "Not reported" : "Not associated"),
    ],
    [
      "Port",
      associatedPort && associatedPortHref ? (
        <ResourceLink
          href={associatedPortHref}
          prefetch={false}
        >
          {associatedPort.name}
        </ResourceLink>
      ) : (
        floatingIp.data.port_id
          ? references.isPending && portIds.length > 0
            ? "Loading port..."
            : "Port unavailable"
          : "None"
      ),
    ],
    [
      "Port ID",
      associatedPort && associatedPortHref ? (
        <ResourceLink
          href={associatedPortHref}
          prefetch={false}
          className="font-mono text-xs"
        >
          {associatedPort.id}
        </ResourceLink>
      ) : floatingIp.data.port_id ? (
        <ResourceDetailId id={floatingIp.data.port_id} label="Copy port ID" />
      ) : (
        "None"
      ),
    ],
    [
      "Router ID",
      floatingIp.data.router_id ? (
        <ResourceLink
          href={`/networking/routers/${encodeURIComponent(floatingIp.data.router_id)}`}
          className="font-mono text-xs"
        >
          {floatingIp.data.router_id}
        </ResourceLink>
      ) : (
        "None"
      ),
    ],
    [
      "External network ID",
      <ResourceLink
        key="external-network"
        href={`/networking/networks/${encodeURIComponent(floatingIp.data.floating_network_id)}`}
        className="font-mono text-xs"
      >
        {floatingIp.data.floating_network_id}
      </ResourceLink>,
    ],
  ];
  return (
    <div className="space-y-6">
      <RecentResourceTracker
        kind="floating-ip"
        id={floatingIp.data.id}
        name={floatingIp.data.floating_ip_address}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Globe2 className="size-5 text-muted-foreground" />
            <h2 className="font-mono text-xl font-semibold">
              {floatingIp.data.floating_ip_address}
            </h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Floating IP</p>
        </div>
        {owned ? (
          <FloatingIpDetailActions
            checkReleasePtr={dns.available}
            dnsReleaseWarning={dnsReleaseWarning}
            onCheckDnsBeforeRelease={
              dns.available ? () => void dns.query.refetch() : undefined
            }
            floatingIp={floatingIp.data}
            projectId={projectId}
            portForwardingCount={
              portForwardingSupport.status === "unsupported"
                ? 0
                : (portForwardings.data?.length ?? null)
            }
            qosSupport={qosSupport}
            regionId={regionId}
            revisionChecksAvailable={revisionChecksAvailable}
          />
        ) : (
          <Badge variant="outline">Read-only context</Badge>
        )}
      </div>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Address details</h3>
        <div className="divide-y rounded-md border">
          {rows.map(([label, value]) => (
            <div
              key={label}
              className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]"
            >
              <span className="text-muted-foreground">{label}</span>
              <div className="min-w-0 wrap-anywhere">{value}</div>
            </div>
          ))}
        </div>
      </section>
      {dns.available ? (
        <>
          <FloatingIpDnsSection
            scope={dnsScope}
            floatingIpId={floatingIp.data.id}
            address={address}
            allocationRecordName={floatingIpAllocationRecordName(
              floatingIp.data,
            )}
            lookup={dns.query}
          />
          <FloatingIpReverseDnsSection
            key={`${regionId}:${projectId}:${floatingIp.data.id}:${address}`}
            scope={dnsScope}
            floatingIpId={floatingIp.data.id}
            address={address}
          />
        </>
      ) : null}
      <NeutronResourceTagsSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        resource={floatingIp.data}
        resourceType="floating-ip"
        support={tagSupport}
      />
      <FloatingIpPortForwardingSection
        baseSupport={portForwardingSupport}
        descriptionSupport={portForwardingDescriptionSupport}
        floatingIp={floatingIp.data}
        owned={owned}
        ports={ports}
        projectId={projectId}
        rangeSupport={portForwardingRangeSupport}
        regionId={regionId}
      />
    </div>
  );
}
