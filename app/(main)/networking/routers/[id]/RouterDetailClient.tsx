"use client";

import { useMemo } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Router as RouterIcon } from "lucide-react";

import { RouterDetailActions } from "@/components/Network/RouterDetailActions";
import { RouterExternalGateways } from "@/components/Network/RouterExternalGateways";
import { RouterSubnetInterfaces } from "@/components/Network/RouterSubnetInterfaces";
import { NeutronResourceTagsSection } from "@/components/Network/NeutronResourceTagsSection";
import { QosPolicyLink } from "@/components/Network/QosPolicySelect";
import { RouterStaticRoutes } from "@/components/Network/RouterStaticRoutes";
import { RouterConntrackHelperSection } from "@/components/Network/RouterConntrackHelperSection";
import { Badge } from "@/components/ui/badge";
import {
  addressScopeChoicesQueryOptions,
  externalNetworksQueryOptions,
  qosPoliciesQueryOptions,
  routerPortsQueryOptions,
  routerQueryOptions,
  subnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { listNetworkAddressScopeReferences } from "@/lib/openstack/neutron-address-scope-actions";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { isRouterInterfacePort } from "@/lib/openstack/neutron-topology";
import { neutronPrimaryGatewayQos } from "@/lib/openstack/neutron-gateway-qos";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import {
  routerExternalGatewayMultihomingAvailable,
  routerExternalGateways,
} from "@/lib/openstack/neutron-router-gateways";

interface Props {
  addressScopesSupported: boolean;
  availabilityZoneSupport: OpenStackFeatureSupport;
  canManageAdminOnlyRouterSettings: boolean;
  conntrackHelperSupport: OpenStackFeatureSupport;
  defaultRouteBfdSupport: OpenStackFeatureSupport;
  defaultRouteEcmpSupport: OpenStackFeatureSupport;
  id: string;
  multihomingSupport: OpenStackFeatureSupport;
  projectId: string;
  qosGatewaySupport: OpenStackFeatureSupport;
  regionId: string;
  routeSupport: OpenStackFeatureSupport;
  tagSupport: OpenStackFeatureSupport;
}

export function RouterDetailClient({
  addressScopesSupported,
  availabilityZoneSupport,
  canManageAdminOnlyRouterSettings,
  conntrackHelperSupport,
  defaultRouteBfdSupport,
  defaultRouteEcmpSupport,
  id,
  multihomingSupport,
  projectId,
  qosGatewaySupport,
  regionId,
  routeSupport,
  tagSupport,
}: Props) {
  const router = useSuspenseQuery(routerQueryOptions(regionId, projectId, id));
  const ports = useSuspenseQuery(
    routerPortsQueryOptions(regionId, projectId, id),
  );
  const subnets = useSuspenseQuery(subnetsQueryOptions(regionId, projectId));
  const externalNetworks = useSuspenseQuery(
    externalNetworksQueryOptions(regionId, projectId),
  );
  const gatewayQos = neutronPrimaryGatewayQos(router.data);
  const gatewayPolicyId = gatewayQos?.direct ?? gatewayQos?.inherited;
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled:
      qosGatewaySupport.status !== "unsupported" ||
      Boolean(gatewayPolicyId),
  });
  const interfacePorts = useMemo(
    () => ports.data.filter(isRouterInterfacePort),
    [ports.data],
  );
  const gateways = routerExternalGateways(router.data);
  const networkIds = [...new Set([...interfacePorts, ...gateways].map(({ network_id }) => network_id))].sort();
  const scope = { regionId, projectId };
  const networkScopes = useQuery({
    queryKey: [regionId, projectId, "router-network-address-scopes", id, networkIds],
    queryFn: () => listNetworkAddressScopeReferences(scope, networkIds),
    enabled: addressScopesSupported && networkIds.length > 0,
    retry: false,
  });
  const addressScopes = useQuery({
    ...addressScopeChoicesQueryOptions(scope),
    enabled: addressScopesSupported && Boolean(networkScopes.data?.some(({ ipv4_address_scope, ipv6_address_scope }) =>
      ipv4_address_scope || ipv6_address_scope)),
  });
  const networkScopesById = new Map(networkScopes.data?.map((network) => [network.id, network]));
  const attachmentScopeProps = {
    supported: addressScopesSupported,
    loadingNetwork: networkScopes.isLoading,
    networkUnavailable: networkScopes.isError,
    scopes: addressScopes.isError ? undefined : addressScopes.data,
    loadingScopes: addressScopes.isLoading,
  };
  const multihomingAvailable = routerExternalGatewayMultihomingAvailable(
    router.data,
    multihomingSupport,
  );
  const primaryGateway = gateways[0];
  const externalNetworkById = useMemo(
    () =>
      new Map(externalNetworks.data.map((network) => [network.id, network])),
    [externalNetworks.data],
  );
  const gatewayNetwork = primaryGateway
    ? externalNetworkById.get(primaryGateway.network_id)
    : undefined;
  const routes = router.data.routes ?? [];
  const owned =
    router.data.project_id === projectId || router.data.tenant_id === projectId;

  return (
    <div className="space-y-6">
      <RecentResourceTracker
        kind="router"
        id={router.data.id}
        name={router.data.name || router.data.id}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <RouterIcon className="mt-1 size-5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
              {router.data.name || router.data.id}
            </h2>
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {router.data.id}
          </p>
        </div>
        {owned ? (
          <RouterDetailActions
            canManageAdminOnlyRouterSettings={canManageAdminOnlyRouterSettings}
            routerResource={router.data}
            externalNetworks={externalNetworks.data}
            interfacePorts={interfacePorts}
            subnets={subnets.data}
            projectId={projectId}
            defaultRouteBfdSupport={defaultRouteBfdSupport}
            defaultRouteEcmpSupport={defaultRouteEcmpSupport}
            multihomingAvailable={multihomingAvailable}
            qosGatewaySupport={qosGatewaySupport}
            regionId={regionId}
          />
        ) : (
          <Badge variant="outline">Read-only context</Badge>
        )}
      </div>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Router details</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Status</p>
            <Badge
              className="mt-2"
              variant={
                router.data.status === "ACTIVE" ? "secondary" : "outline"
              }
            >
              {router.data.status}
            </Badge>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">External gateways</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-medium">
              {gatewayNetwork ? (
                <ResourceLink
                  className="min-w-0 wrap-anywhere"
                  href={`/networking/networks/${encodeURIComponent(gatewayNetwork.id)}`}
                >
                  {gatewayNetwork.name?.trim() || gatewayNetwork.id}
                </ResourceLink>
              ) : primaryGateway ? (
                <span className="min-w-0 font-mono text-xs wrap-anywhere">
                  {primaryGateway.network_id}
                </span>
              ) : (
                "Not connected"
              )}
              {gateways.length > 1 ? (
                <Badge variant="outline">+{gateways.length - 1}</Badge>
              ) : null}
            </div>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">SNAT</p>
            <p className="mt-2 text-sm font-medium">
              {primaryGateway
                ? primaryGateway.enable_snat
                  ? "Enabled"
                  : "Disabled"
                : "Not configured"}
            </p>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-xs text-muted-foreground">Interfaces</p>
            <p className="mt-2 text-sm font-medium">{interfacePorts.length}</p>
          </div>
          {qosGatewaySupport.status !== "unsupported" ||
          gatewayPolicyId ? (
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">
                Gateway QoS policy
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 break-words text-sm font-medium">
                {gatewayQos ? <QosPolicyLink policies={qosPolicies.data ?? []} policyId={gatewayPolicyId} /> : "Not reported"}
                {gatewayPolicyId ? <Badge variant="outline">{gatewayQos?.direct ? "Direct" : "Inherited"}</Badge> : null}
              </div>
            </div>
          ) : null}
          {availabilityZoneSupport.status === "unsupported" ? null : (
            <>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">
                  Availability zone hints
                </p>
                <p className="mt-2 break-words text-sm font-medium">
                  {router.data.availability_zone_hints?.join(", ") ||
                    "Cloud scheduler"}
                </p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">
                  Availability zones
                </p>
                <p className="mt-2 break-words text-sm font-medium">
                  {router.data.availability_zones?.join(", ") ||
                    "None reported"}
                </p>
              </div>
            </>
          )}
          {defaultRouteEcmpSupport.status !== "unsupported" ||
          router.data.enable_default_route_ecmp !== undefined ? (
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">
                Default-route ECMP
              </p>
              <p className="mt-2 text-sm font-medium">
                {router.data.enable_default_route_ecmp ? "Enabled" : "Disabled"}
              </p>
            </div>
          ) : null}
          {defaultRouteBfdSupport.status !== "unsupported" ||
          router.data.enable_default_route_bfd !== undefined ? (
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">Default-route BFD</p>
              <p className="mt-2 text-sm font-medium">
                {router.data.enable_default_route_bfd ? "Enabled" : "Disabled"}
              </p>
            </div>
          ) : null}
        </div>
      </section>
      <NeutronResourceTagsSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        resource={router.data}
        resourceType="router"
        support={tagSupport}
      />
      <RouterExternalGateways
        gateways={gateways}
        externalNetworks={externalNetworkById}
        addressScopes={attachmentScopeProps}
        networkScopes={networkScopesById}
        removeScope={
          multihomingAvailable &&
          multihomingSupport.status !== "unsupported" &&
          neutronResourceOwnedByProject(router.data, projectId)
            ? { projectId, regionId, routerId: router.data.id }
            : undefined
        }
      />
      <RouterConntrackHelperSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        routerId={router.data.id}
        support={conntrackHelperSupport}
      />
      <RouterStaticRoutes
        routes={routes}
        owned={neutronResourceOwnedByProject(router.data, projectId)}
        support={routeSupport}
        projectId={projectId}
        regionId={regionId}
        routerId={router.data.id}
      />
      <RouterSubnetInterfaces
        ports={interfacePorts}
        subnets={subnets.data}
        addressScopes={attachmentScopeProps}
        networkScopes={networkScopesById}
        routerOwned={neutronResourceOwnedByProject(router.data, projectId)}
        routerId={router.data.id}
        projectId={projectId}
        regionId={regionId}
      />
    </div>
  );
}
