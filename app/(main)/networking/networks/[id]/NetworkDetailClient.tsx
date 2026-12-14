"use client";

import { useMemo } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Network as NetworkIcon } from "lucide-react";

import { NetworkDetailActions } from "@/components/Network/NetworkDetailActions";
import { networkAddressScopeRows } from "@/components/Network/NetworkAddressScopeRows";
import { NetworkIpAvailabilitySection } from "@/components/Network/NetworkIpAvailabilitySection";
import { NetworkSubnetsSection } from "@/components/Network/NetworkSubnetsSection";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { NeutronResourceTagsSection } from "@/components/Network/NeutronResourceTagsSection";
import { QosPolicyLink } from "@/components/Network/QosPolicySelect";
import { Badge } from "@/components/ui/badge";
import {
  addressScopeChoicesQueryOptions,
  networkQueryOptions,
  networkIpAvailabilityQueryOptions,
  networkSubnetsQueryOptions,
  portsQueryOptions,
  qosPoliciesQueryOptions,
  routersQueryOptions,
  subnetPoolsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { NEUTRON_IPV6_PD_POOL_ID } from "@/lib/openstack/neutron-subnet-pool-model";

interface NetworkDetailClientProps {
  addressScopesSupported: boolean;
  availabilityZoneSupport: OpenStackFeatureSupport;
  canManageGatewayAccess: boolean;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  gatewayAccessSupported: boolean;
  id: string;
  selectedSubnetId?: string;
  mtuSupport: OpenStackFeatureSupport;
  ipAvailabilitySupport: OpenStackFeatureSupport;
  portSecuritySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  rbacSupport: OpenStackFeatureSupport;
  tagSupport: OpenStackFeatureSupport;
  projectId: string;
  regionId: string;
  subnetDnsPublishSupport: OpenStackFeatureSupport;
  subnetPoolAllocationSupported: boolean;
  defaultSubnetPoolSupported: boolean;
  vlanTransparencySupport: OpenStackFeatureSupport;
}

function DetailGrid({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <div className="divide-y rounded-md border">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4"
        >
          <span className="text-muted-foreground">{label}</span>
          <span className="min-w-0 break-words">{value}</span>
        </div>
      ))}
    </div>
  );
}

export function NetworkDetailClient({
  addressScopesSupported,
  availabilityZoneSupport,
  canManageGatewayAccess,
  dnsIntegrationSupport,
  gatewayAccessSupported,
  id,
  selectedSubnetId,
  ipAvailabilitySupport,
  mtuSupport,
  portSecuritySupport,
  qosSupport,
  rbacSupport,
  tagSupport,
  projectId,
  regionId,
  subnetDnsPublishSupport,
  subnetPoolAllocationSupported,
  defaultSubnetPoolSupported,
  vlanTransparencySupport,
}: NetworkDetailClientProps) {
  const network = useSuspenseQuery(
    networkQueryOptions(regionId, projectId, id),
  );
  const canResolveAddressScopes =
    addressScopesSupported &&
    Boolean(network.data.ipv4_address_scope || network.data.ipv6_address_scope);
  const addressScopes = useQuery({
    ...addressScopeChoicesQueryOptions({ regionId, projectId }),
    enabled: canResolveAddressScopes,
  });
  const visibleAddressScopes =
    canResolveAddressScopes && !addressScopes.isError
      ? addressScopes.data
      : undefined;
  const loadingAddressScopes =
    canResolveAddressScopes && addressScopes.isLoading;
  const subnets = useSuspenseQuery(
    networkSubnetsQueryOptions(regionId, projectId, id),
  );
  const canResolveSubnetPools =
    subnetPoolAllocationSupported &&
    subnets.data.some(
      ({ subnetpool_id }) =>
        subnetpool_id && subnetpool_id !== NEUTRON_IPV6_PD_POOL_ID,
    );
  const subnetPools = useQuery({
    ...subnetPoolsQueryOptions({ regionId, projectId }),
    enabled: canResolveSubnetPools,
  });
  const resolvedSubnetPools =
    canResolveSubnetPools && !subnetPools.isError
      ? subnetPools.data
      : undefined;
  const subnetPoolsById = useMemo(
    () => new Map(resolvedSubnetPools?.map((pool) => [pool.id, pool])),
    [resolvedSubnetPools],
  );
  const ipAvailability = useQuery({
    ...networkIpAvailabilityQueryOptions(regionId, projectId, id),
    enabled: ipAvailabilitySupport.status !== "unsupported",
  });
  const routers = useSuspenseQuery(routersQueryOptions(regionId, projectId));
  const ports = useSuspenseQuery(portsQueryOptions(regionId, projectId));
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled:
      qosSupport.status !== "unsupported" ||
      Boolean(network.data.qos_policy_id),
  });
  const owned = neutronResourceOwnedByProject(network.data, projectId);
  const showProjectSharing = owned && rbacSupport.status === "supported";
  const external = network.data["router:external"];
  const showGatewayAccess =
    showProjectSharing &&
    gatewayAccessSupported &&
    typeof external === "boolean" &&
    (external || canManageGatewayAccess);
  const networkRows = useMemo<Array<[string, React.ReactNode]>>(
    () => [
      ["ID", network.data.id],
      [
        "Status",
        <Badge
          key="status"
          variant={network.data.status === "ACTIVE" ? "secondary" : "outline"}
        >
          {network.data.status}
        </Badge>,
      ],
      ["Description", network.data.description || "None"],
      ["Admin state", network.data.admin_state_up ? "Up" : "Down"],
      ["MTU", network.data.mtu],
      ...(vlanTransparencySupport.status === "unsupported" &&
      network.data.vlan_transparent == null
        ? []
        : ([
            [
              "VLAN transparent",
              network.data.vlan_transparent == null
                ? "Not reported"
                : network.data.vlan_transparent
                  ? "Enabled"
                  : "Disabled",
            ],
          ] as Array<[string, React.ReactNode]>)),
      ...(dnsIntegrationSupport.status !== "unsupported" ||
      network.data.dns_domain
        ? ([["DNS domain", network.data.dns_domain || "None"]] as Array<
            [string, React.ReactNode]
          >)
        : []),
      ...(portSecuritySupport.status === "unsupported"
        ? []
        : ([
            [
              "Port security",
              network.data.port_security_enabled ? "Enabled" : "Disabled",
            ],
          ] as Array<[string, React.ReactNode]>)),
      ...(qosSupport.status === "unsupported" && !network.data.qos_policy_id
        ? []
        : ([
            [
              "QoS policy",
              <QosPolicyLink
                key="qos-policy"
                policies={qosPolicies.data ?? []}
                policyId={network.data.qos_policy_id}
              />,
            ],
          ] as Array<[string, React.ReactNode]>)),
      ...(!showProjectSharing
        ? ([["Shared", network.data.shared ? "Yes" : "No"]] as Array<
            [string, React.ReactNode]
          >)
        : []),
      ["External", network.data["router:external"] ? "Yes" : "No"],
      ...networkAddressScopeRows({
        network: network.data,
        supported: addressScopesSupported,
        scopes: visibleAddressScopes,
        loading: loadingAddressScopes,
      }),
      ...(availabilityZoneSupport.status === "unsupported"
        ? []
        : ([
            [
              "Availability zone hints",
              network.data.availability_zone_hints?.join(", ") ||
                "Cloud scheduler",
            ],
            [
              "Availability zones",
              network.data.availability_zones?.join(", ") || "None reported",
            ],
          ] as Array<[string, React.ReactNode]>)),
    ],
    [
      addressScopesSupported,
      availabilityZoneSupport.status,
      dnsIntegrationSupport.status,
      loadingAddressScopes,
      network.data,
      portSecuritySupport.status,
      qosPolicies.data,
      qosSupport.status,
      showProjectSharing,
      vlanTransparencySupport.status,
      visibleAddressScopes,
    ],
  );

  return (
    <div className="space-y-6">
      <RecentResourceTracker
        kind="network"
        id={network.data.id}
        name={network.data.name || network.data.id}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <NetworkIcon className="size-5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
              {network.data.name || network.data.id}
            </h2>
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {network.data.id}
          </p>
        </div>
        {owned ? (
          <NetworkDetailActions
            dnsIntegrationSupport={dnsIntegrationSupport}
            mtuSupport={mtuSupport}
            network={network.data}
            portSecuritySupport={portSecuritySupport}
            qosSupport={qosSupport}
            projectId={projectId}
            regionId={regionId}
            subnetDnsPublishSupport={subnetDnsPublishSupport}
            subnetPoolAllocationSupported={subnetPoolAllocationSupported}
            defaultSubnetPoolSupported={defaultSubnetPoolSupported}
            subnets={subnets.data}
          />
        ) : (
          <Badge variant="outline">
            {network.data.shared ? "Shared network" : "Read-only context"}
          </Badge>
        )}
      </div>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Network details</h3>
        <DetailGrid rows={networkRows} />
      </section>
      {showProjectSharing ? (
        <NeutronProjectSharing
          key={`${regionId}:${projectId}:${id}`}
          scope={{ regionId, projectId }}
          resource="network"
          resourceId={id}
        />
      ) : null}
      {showGatewayAccess ? (
        <NeutronProjectSharing
          key={`${regionId}:${projectId}:${id}:gateway`}
          scope={{ regionId, projectId }}
          resource="network"
          resourceId={id}
          access="gateway"
          canManage={canManageGatewayAccess}
        />
      ) : null}
      <NeutronResourceTagsSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        resource={network.data}
        resourceType="network"
        support={tagSupport}
      />
      {ipAvailabilitySupport.status !== "unsupported" ? (
        ipAvailability.isPending ? (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">IP capacity</h3>
            <div className="rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
              Loading IP availability…
            </div>
          </section>
        ) : ipAvailability.isError ? (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">IP capacity</h3>
            <div className="rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
              IP availability could not be loaded.
            </div>
          </section>
        ) : (
          <NetworkIpAvailabilitySection
            result={ipAvailability.data}
            support={ipAvailabilitySupport}
          />
        )
      ) : null}
      <NetworkSubnetsSection
        subnets={subnets.data}
        selectedSubnetId={selectedSubnetId}
        ports={ports.data}
        routers={routers.data}
        subnetPoolsById={subnetPoolsById}
        showSubnetPools={
          subnetPoolAllocationSupported ||
          subnets.data.some((subnet) => Boolean(subnet.subnetpool_id))
        }
        loadingSubnetPools={canResolveSubnetPools && subnetPools.isLoading}
        subnetDnsPublishSupport={subnetDnsPublishSupport}
        projectId={projectId}
        regionId={regionId}
      />
    </div>
  );
}
