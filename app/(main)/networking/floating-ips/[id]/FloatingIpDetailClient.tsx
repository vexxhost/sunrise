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
  portsQueryOptions,
  qosPoliciesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { floatingIpAllocationRecordName } from "@/lib/openstack/floating-ip-dns";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";

export function FloatingIpDetailClient({
  designateAvailable,
  dnsIntegrationSupport,
  id,
  projectId,
  qosNetworkPolicySupport,
  qosSupport,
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
  tagSupport: OpenStackFeatureSupport;
  portForwardingDescriptionSupport: OpenStackFeatureSupport;
  portForwardingRangeSupport: OpenStackFeatureSupport;
  portForwardingSupport: OpenStackFeatureSupport;
  regionId: string;
}) {
  const floatingIp = useSuspenseQuery(
    floatingIpQueryOptions(regionId, projectId, id),
  );
  const ports = useSuspenseQuery(portsQueryOptions(regionId, projectId));
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled:
      qosSupport.status !== "unsupported" ||
      qosNetworkPolicySupport.status !== "unsupported" ||
      Boolean(floatingIp.data.qos_policy_id) ||
      Boolean(floatingIp.data.qos_network_policy_id),
  });
  const associatedPort = ports.data.find(
    (port) => port.id === floatingIp.data.port_id,
  );
  const owned =
    floatingIp.data.project_id === projectId ||
    floatingIp.data.tenant_id === projectId;
  const ownsForwardings = neutronResourceOwnedByProject(floatingIp.data, projectId);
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
    enabled: ownsForwardings && portForwardingSupport.status !== "unsupported",
  });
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
      associatedPort ? (
        <ResourceLink
          href={`/networking/ports/${encodeURIComponent(associatedPort.id)}`}
        >
          {associatedPort.name || associatedPort.id}
        </ResourceLink>
      ) : (
        "None"
      ),
    ],
    [
      "Port ID",
      floatingIp.data.port_id ? (
        <ResourceLink
          href={`/networking/ports/${encodeURIComponent(floatingIp.data.port_id)}`}
          className="font-mono text-xs"
        >
          {floatingIp.data.port_id}
        </ResourceLink>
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
            ports={ports.data}
            projectId={projectId}
            portForwardingCount={
              portForwardingSupport.status === "unsupported"
                ? 0
                : (portForwardings.data?.length ?? null)
            }
            qosSupport={qosSupport}
            regionId={regionId}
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
              <span className="min-w-0 break-words">{value}</span>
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
        owned={ownsForwardings}
        ports={ports.data}
        projectId={projectId}
        rangeSupport={portForwardingRangeSupport}
        regionId={regionId}
      />
    </div>
  );
}
