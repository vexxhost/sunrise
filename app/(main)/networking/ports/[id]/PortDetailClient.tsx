"use client";

import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { EthernetPort } from "lucide-react";
import { z } from "zod";

import { PortDetailActions } from "@/components/Network/PortDetailActions";
import { PortAllowedAddressPairs, PortFixedAddresses } from "@/components/Network/PortAddressSections";
import { PortPlacementRequirements } from "@/components/Network/PortPlacementRequirements";
import { PortSecurityGroupsSection } from "@/components/Network/PortSecurityGroupsSection";
import { PortDnsAssignments, PortExtraDhcpOptions } from "@/components/Network/PortDnsDhcpSections";
import { NeutronResourceTagsSection } from "@/components/Network/NeutronResourceTagsSection";
import { portTableName } from "@/components/Network/NetworkTableCells";
import { QosPolicyLink } from "@/components/Network/QosPolicySelect";
import { Badge } from "@/components/ui/badge";
import {
  networkQueryOptions,
  portQueryOptions,
  qosPoliciesQueryOptions,
  portSecurityGroupChoicesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { normalizeMutationProjectId } from "@/lib/mutations";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { neutronPortVnicTypeLabel } from "@/lib/openstack/neutron-port-vnic-types";
import {
  neutronPortHardwareOffloadTypeLabel,
  neutronPortNumaAffinityPolicyLabel,
} from "@/lib/openstack/neutron-port-placement";
import { neutronPortIpAllocationLabel } from "@/lib/openstack/neutron-port-resource-requests";
import { instanceInterfaceHref } from "@/lib/openstack/nova-instance-navigation";

const serverIdSchema = z.uuid().toLowerCase();

interface PortDetailClientProps {
  allowedAddressPairsSupport: OpenStackFeatureSupport;
  dnsDomainPortsSupport: OpenStackFeatureSupport;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  extraDhcpOptionsSupport: OpenStackFeatureSupport;
  hardwareOffloadSupport: OpenStackFeatureSupport;
  id: string;
  ipAllocationSupport: OpenStackFeatureSupport;
  numaAffinitySupport: OpenStackFeatureSupport;
  numaSocketSupport: OpenStackFeatureSupport;
  portBindingSupport: OpenStackFeatureSupport;
  portMacAddressRegenerationSupport: OpenStackFeatureSupport;
  portSecuritySupport: OpenStackFeatureSupport;
  qosNetworkPolicySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  projectId: string;
  regionId: string;
  rejectMulticastAddressPairs: boolean;
  resourceRequestSupport: OpenStackFeatureSupport;
  securityGroupSupport: OpenStackFeatureSupport;
  tagSupport: OpenStackFeatureSupport;
  trustedVifSupport: OpenStackFeatureSupport;
  uplinkStatusPropagationSupport: OpenStackFeatureSupport;
  uplinkStatusPropagationUpdateSupport: OpenStackFeatureSupport;
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{value}</span>
    </div>
  );
}

export function PortDetailClient({
  allowedAddressPairsSupport,
  dnsDomainPortsSupport,
  dnsIntegrationSupport,
  extraDhcpOptionsSupport,
  hardwareOffloadSupport,
  id,
  ipAllocationSupport,
  numaAffinitySupport,
  numaSocketSupport,
  portBindingSupport,
  portMacAddressRegenerationSupport,
  portSecuritySupport,
  projectId,
  qosNetworkPolicySupport,
  qosSupport,
  regionId,
  rejectMulticastAddressPairs,
  resourceRequestSupport,
  securityGroupSupport,
  tagSupport,
  trustedVifSupport,
  uplinkStatusPropagationSupport,
  uplinkStatusPropagationUpdateSupport,
}: PortDetailClientProps) {
  const port = useSuspenseQuery(portQueryOptions(regionId, projectId, id));
  const network = useSuspenseQuery(
    networkQueryOptions(regionId, projectId, port.data.network_id),
  );
  const groups = useQuery({
    ...portSecurityGroupChoicesQueryOptions(regionId, projectId),
    enabled: securityGroupSupport.status !== "unsupported" && port.data.security_groups != null,
  });
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled:
      qosSupport.status !== "unsupported" ||
      qosNetworkPolicySupport.status !== "unsupported" ||
      Boolean(port.data.qos_policy_id) ||
      Boolean(port.data.qos_network_policy_id),
  });
  const project = normalizeMutationProjectId(projectId);
  const portProject = port.data.project_id ?? port.data.tenant_id;
  const computeAttached =
    port.data.device_owner.startsWith("compute:") &&
    Boolean(port.data.device_id);
  const attachedServerId =
    computeAttached &&
    project &&
    normalizeMutationProjectId(portProject) === project
      ? serverIdSchema.safeParse(port.data.device_id).data
      : undefined;
  const attachmentQuery = useQuery({
    ...serverQueryOptions(regionId, projectId, attachedServerId ?? "", {
      errorMode: "return-null",
    }),
    enabled: Boolean(attachedServerId),
    retry: false,
  });
  const groupCatalogStatus = securityGroupSupport.status === "unsupported"
    ? "unsupported"
    : groups.isError ? "failed" : groups.isPending ? "loading" : "ready";
  const instance = attachmentQuery.isSuccess ? attachmentQuery.data : undefined;
  const server =
    attachedServerId &&
    typeof instance?.id === "string" &&
    instance.id.toLowerCase() === attachedServerId &&
    typeof instance.tenant_id === "string" &&
    normalizeMutationProjectId(instance.tenant_id) === project
      ? instance
      : undefined;
  const routerOwned =
    port.data.device_owner.startsWith("network:router") &&
    Boolean(port.data.device_id);
  const attachmentHref = server
    ? instanceInterfaceHref(server.id, port.data.id, { projectId, regionId })
    : routerOwned
      ? `/networking/routers/${encodeURIComponent(port.data.device_id)}`
      : undefined;
  const attachmentLabel = server
    ? server.name || server.id
    : routerOwned
      ? "Router"
      : computeAttached
        ? attachedServerId && attachmentQuery.isPending
          ? "Loading instance..."
          : "Instance unavailable"
        : port.data.device_owner || "Unattached";
  const owned =
    port.data.project_id === projectId || port.data.tenant_id === projectId;
  const portDisplayName = portTableName(port.data);

  return (
    <div className="space-y-6">
      <RecentResourceTracker
        kind="port"
        id={port.data.id}
        name={portDisplayName}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <EthernetPort className="mt-1 size-5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
              {portDisplayName}
            </h2>
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {port.data.id}
          </p>
        </div>
        {owned ? (
          <PortDetailActions
            allowedAddressPairsSupport={allowedAddressPairsSupport}
            dnsDomainPortsSupport={dnsDomainPortsSupport}
            dnsIntegrationSupport={dnsIntegrationSupport}
            extraDhcpOptionsSupport={extraDhcpOptionsSupport}
            numaAffinitySupport={numaAffinitySupport}
            numaSocketSupport={numaSocketSupport}
            port={port.data}
            portBindingSupport={portBindingSupport}
            portMacAddressRegenerationSupport={
              portMacAddressRegenerationSupport
            }
            portSecuritySupport={portSecuritySupport}
            qosSupport={qosSupport}
            groups={groups.data ?? []}
            groupsError={groups.isError}
            groupsLoading={groups.isLoading}
            groupsRetrying={groups.isFetching}
            onRetryGroups={() => void groups.refetch()}
            projectId={projectId}
            regionId={regionId}
            rejectMulticastAddressPairs={rejectMulticastAddressPairs}
            securityGroupSupport={securityGroupSupport}
            trustedVifSupport={trustedVifSupport}
            uplinkStatusPropagationSupport={uplinkStatusPropagationSupport}
            uplinkStatusPropagationUpdateSupport={
              uplinkStatusPropagationUpdateSupport
            }
          />
        ) : (
          <Badge variant="outline">Read-only context</Badge>
        )}
      </div>

      <NeutronResourceTagsSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        resource={port.data}
        resourceType="port"
        support={tagSupport}
      />

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Port details</h3>
        <div className="divide-y rounded-md border">
          <DetailRow label="Status" value={port.data.status} />
          <DetailRow
            label="Network"
            value={
              <ResourceLink
                href={`/networking/networks/${encodeURIComponent(network.data.id)}`}
              >
                {network.data.name || network.data.id}
              </ResourceLink>
            }
          />
          {qosSupport.status !== "unsupported" || port.data.qos_policy_id ? (
            <DetailRow
              label="Direct QoS policy"
              value={<QosPolicyLink policies={qosPolicies.data ?? []} policyId={port.data.qos_policy_id} />}
            />
          ) : null}
          {qosNetworkPolicySupport.status !== "unsupported" ||
          port.data.qos_network_policy_id ? (
            <DetailRow
              label="Network QoS policy"
              value={
                <QosPolicyLink
                  policies={qosPolicies.data ?? []}
                  policyId={port.data.qos_network_policy_id}
                  overriddenBy={port.data.qos_policy_id}
                />
              }
            />
          ) : null}
          <DetailRow label="MAC address" value={port.data.mac_address} />
          {ipAllocationSupport.status !== "unsupported" ||
          port.data.ip_allocation ? (
            <DetailRow
              label="IP allocation"
              value={neutronPortIpAllocationLabel(port.data.ip_allocation)}
            />
          ) : null}
          {dnsIntegrationSupport.status !== "unsupported" ||
          port.data.dns_name ? (
            <DetailRow label="DNS name" value={port.data.dns_name || "None"} />
          ) : null}
          {dnsDomainPortsSupport.status !== "unsupported" ||
          port.data.dns_domain ? (
            <DetailRow
              label="DNS domain"
              value={port.data.dns_domain || "None"}
            />
          ) : null}
          <DetailRow
            label="Attachment"
            value={
              attachmentHref ? (
                <ResourceLink href={attachmentHref} prefetch={false}>
                  {attachmentLabel}
                </ResourceLink>
              ) : (
                attachmentLabel
              )
            }
          />
          <DetailRow
            label="Device ID"
            value={
              attachmentHref ? (
                <ResourceLink
                  href={attachmentHref}
                  prefetch={false}
                  className="font-mono text-xs"
                >
                  {port.data.device_id}
                </ResourceLink>
              ) : (
                port.data.device_id || "None"
              )
            }
          />
          <DetailRow
            label="Admin state"
            value={port.data.admin_state_up ? "Up" : "Down"}
          />
          {uplinkStatusPropagationSupport.status !== "unsupported" ||
          port.data.propagate_uplink_status !== undefined ? (
            <DetailRow
              label="Uplink status propagation"
              value={
                port.data.propagate_uplink_status === undefined
                  ? "Not reported"
                  : port.data.propagate_uplink_status
                    ? "Enabled"
                    : "Disabled"
              }
            />
          ) : null}
          {portSecuritySupport.status !== "unsupported" ? (
            <DetailRow
              label="Port security"
              value={port.data.port_security_enabled ? "Enabled" : "Disabled"}
            />
          ) : null}
          <DetailRow
            label="vNIC type"
            value={neutronPortVnicTypeLabel(port.data["binding:vnic_type"])}
          />
          {numaAffinitySupport.status !== "unsupported" ||
          port.data.numa_affinity_policy != null ? (
            <DetailRow
              label="NUMA affinity"
              value={neutronPortNumaAffinityPolicyLabel(
                port.data.numa_affinity_policy,
              )}
            />
          ) : null}
          {hardwareOffloadSupport.status !== "unsupported" ||
          port.data.hardware_offload_type ? (
            <DetailRow
              label="Hardware offload"
              value={neutronPortHardwareOffloadTypeLabel(
                port.data.hardware_offload_type,
              )}
            />
          ) : null}
          {trustedVifSupport.status !== "unsupported" ||
          port.data.trusted != null ? (
            <DetailRow
              label="Trusted VIF"
              value={
                port.data.trusted == null
                  ? "Not reported"
                  : port.data.trusted
                    ? "Trusted"
                    : "Not trusted"
              }
            />
          ) : null}
        </div>
      </section>

      {dnsIntegrationSupport.status !== "unsupported" ||
      port.data.dns_assignment?.length ? (
        <PortDnsAssignments assignments={port.data.dns_assignment} />
      ) : null}

      <PortPlacementRequirements
        port={port.data}
        support={resourceRequestSupport}
      />

      <div
        className={
          securityGroupSupport.status === "unsupported" &&
          !port.data.security_groups?.length &&
          allowedAddressPairsSupport.status === "unsupported"
            ? "grid gap-6"
            : "grid gap-6 lg:grid-cols-2"
        }
      >
        <PortFixedAddresses port={port.data} network={network.data} />
        <PortSecurityGroupsSection
          groupIds={port.data.security_groups}
          catalog={groups.data}
          status={groupCatalogStatus}
          projectId={projectId}
          retrying={groups.isFetching}
          onRetry={() => void groups.refetch()}
        />
        {allowedAddressPairsSupport.status !== "unsupported" ||
        port.data.allowed_address_pairs?.length ? (
          <PortAllowedAddressPairs port={port.data} />
        ) : null}
        {extraDhcpOptionsSupport.status !== "unsupported" ||
        port.data.extra_dhcp_opts?.length ? (
          <PortExtraDhcpOptions options={port.data.extra_dhcp_opts} />
        ) : null}
      </div>
    </div>
  );
}
