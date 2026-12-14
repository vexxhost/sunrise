/**
 * TanStack Query options for Neutron (Network) API
 */

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { openstack } from "@/lib/openstack/actions";
import {
  getProjectVisibleAddressGroup,
  listProjectOwnedAddressGroups,
  listProjectVisibleAddressGroups,
} from "@/lib/openstack/neutron-address-group-actions";
import { listProjectFloatingIpPortForwardings } from "@/lib/openstack/neutron-port-forwarding-actions";
import { listProjectRouterConntrackHelpers } from "@/lib/openstack/neutron-router-conntrack-helper-actions";
import { getNetworkIpAvailability } from "@/lib/openstack/neutron-ip-availability-actions";
import { listProjectNeutronResourcesByTags } from "@/lib/openstack/neutron-tag-filter-actions";
import { NEUTRON_RBAC_INVENTORY_QUERY, type NeutronGrantResource } from "@/lib/openstack/neutron-rbac-inventory";
import { listNeutronRbacInventory } from "@/lib/openstack/neutron-rbac-inventory-actions";
import {
  listNeutronResourceProjectShares,
  listOwnedNeutronGrantChoices,
  listNetworkProjectShares,
} from "@/lib/openstack/neutron-rbac-sharing-actions";
import { listAddressScopeChoices, listPortSecurityGroupChoices, listQosPolicyChoices, listSubnetPoolChoices } from "@/lib/openstack/neutron-policy-resource-choices";
import { listProjectQosUsage } from "@/lib/openstack/neutron-qos-usage-actions";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { NetworkProjectAccess, NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import {
  listNovaNetworkCatalog,
  type NovaNetworkCatalog,
} from "@/lib/openstack/nova-network-catalog-actions";
import {
  neutronTagFilterQueryKey,
  type NeutronTagFilter,
} from "@/lib/openstack/neutron-tag-filters";
import { parseNeutronAvailabilityZones } from "@/lib/openstack/neutron-availability-zones";
import type {
  AddressGroup,
  FloatingIp,
  FloatingIpPortForwarding,
  Network,
  NeutronAvailabilityZone,
  Port,
  Router,
  SecurityGroup,
  Subnet,
} from "@/types/openstack";

type DefaultSecurityGroupRule = {
  id: string;
  used_in_default_sg: boolean;
  used_in_non_default_sg: boolean;
};

export function availableNetworkZoneNames(
  zones: NeutronAvailabilityZone[],
  resource: "network" | "router",
) {
  return [
    ...new Set(
      zones
        .filter(
          (zone) => zone.resource === resource && zone.state === "available",
        )
        .map((zone) => zone.name),
    ),
  ].sort((left, right) => left.localeCompare(right));
}

function withQuery(path: string, values: Record<string, string | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export function instanceNetworkCatalogQueryOptions<
  K extends keyof NovaNetworkCatalog,
>(regionId: string | undefined, projectId: string | undefined, resource: K) {
  return queryOptions({
    queryKey: [regionId, projectId, resource, "instance-catalog"],
    queryFn: () =>
      listNovaNetworkCatalog({ regionId, projectId: projectId! }, resource),
    enabled: Boolean(regionId && projectId),
    retry: false,
  });
}

export function addressGroupsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  rbacSharingSupported: boolean,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "network-address-groups",
      rbacSharingSupported,
    ],
    queryFn: () =>
      listProjectVisibleAddressGroups(
        regionId!,
        projectId!,
        rbacSharingSupported,
      ),
    enabled: !!regionId && !!projectId,
  });
}

export function neutronRbacInventoryQueryOptions(regionId: string, projectId: string) {
  return queryOptions({
    queryKey: [regionId, projectId, NEUTRON_RBAC_INVENTORY_QUERY],
    queryFn: () => listNeutronRbacInventory({ regionId, projectId }),
    retry: false,
  });
}

export function ownedNeutronGrantChoicesQueryOptions(scope: NetworkSharingScope, resource: NeutronGrantResource) {
  const catalog = {
    network: "networks",
    address_group: "project-network-address-groups",
    security_group: "security-groups",
    qos_policy: "network-qos-policies",
    address_scope: "address-scopes",
    subnetpool: "subnetpools",
  }[resource];
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, catalog, "rbac-grant-catalog"],
    queryFn: () => listOwnedNeutronGrantChoices(scope, resource),
    retry: false,
  });
}

export function neutronResourceProjectSharesQueryOptions(scope: NetworkSharingScope, id: string, resource: Exclude<NeutronGrantResource, "network">) {
  const key = {
    address_group: "network-address-group",
    security_group: "security-group",
    qos_policy: "network-qos-policy",
    address_scope: "address-scope",
    subnetpool: "subnetpool",
  }[resource];
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, key, id, "project-shares"],
    queryFn: () => listNeutronResourceProjectShares(scope, id, resource),
    retry: false,
  });
}

export function invalidateSecurityGroupRbacQueries(queryClient: QueryClient, regionId: string, id: string) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [region, , resource, groupId] }) =>
      region === regionId && (resource === NEUTRON_RBAC_INVENTORY_QUERY ||
        resource === "security-groups" ||
        (resource === "security-group" && groupId === id)),
  });
}

export function invalidateAddressGroupRbacQueries(queryClient: QueryClient, regionId: string, id: string) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [region, , resource, groupId] }) =>
      region === regionId && (resource === NEUTRON_RBAC_INVENTORY_QUERY ||
        resource === "network-address-groups" || resource === "project-network-address-groups" ||
        (resource === "network-address-group" && groupId === id)),
  });
}

export function networkProjectSharesQueryOptions(scope: NetworkSharingScope, networkId: string, access: NetworkProjectAccess) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "network", networkId, "project-shares", access],
    queryFn: () => listNetworkProjectShares(scope, networkId, access),
    retry: false,
  });
}

export function invalidateNetworkRbacQueries(
  queryClient: QueryClient,
  regionId: string,
  networkId: string,
  access: NetworkProjectAccess,
) {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: [region, , resource, id] }) =>
      region === regionId &&
      (resource === NEUTRON_RBAC_INVENTORY_QUERY ||
        (resource === "network" && id === networkId) ||
        resource === "networks" ||
        (access === "shared" && resource === "shared-networks") ||
        (access === "gateway" &&
          (resource === "external-networks" || resource === "project-networks"))),
  });
}

export function invalidateNeutronGrantQueries(
  queryClient: QueryClient,
  regionId: string,
  resource: NeutronGrantResource,
  id: string,
  access: NetworkProjectAccess,
) {
  switch (resource) {
    case "network":
      return invalidateNetworkRbacQueries(queryClient, regionId, id, access);
    case "address_group":
      return invalidateAddressGroupRbacQueries(queryClient, regionId, id);
    case "security_group":
      return invalidateSecurityGroupRbacQueries(queryClient, regionId, id);
    case "address_scope":
    case "subnetpool":
      return queryClient.invalidateQueries({
        predicate: ({ queryKey: [region, , catalog, resourceId] }) =>
          region === regionId && (catalog === NEUTRON_RBAC_INVENTORY_QUERY ||
            (resource === "subnetpool" && catalog === "subnetpools") ||
            (resource === "address_scope" && catalog === "address-scopes") ||
            (catalog === (resource === "address_scope" ? "address-scope" : "subnetpool") && resourceId === id)),
      });
    case "qos_policy":
      return queryClient.invalidateQueries({
        predicate: ({ queryKey: [region, , catalog, policyId] }) =>
          region === regionId && (catalog === NEUTRON_RBAC_INVENTORY_QUERY ||
            catalog === "network-qos-policies" ||
            ((catalog === "network-qos-policy" || catalog === "network-qos-usage") && policyId === id)),
      });
  }
}

export function projectAddressGroupsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "project-network-address-groups"],
    queryFn: () => listProjectOwnedAddressGroups(regionId!, projectId!),
    enabled: !!regionId && !!projectId,
  });
}

export function isOwnedAddressGroup(
  group: AddressGroup,
  projectId: string,
  projectGroups: AddressGroup[],
) {
  if (group.project_id || group.tenant_id) {
    return neutronResourceOwnedByProject(group, projectId);
  }
  return projectGroups.some((candidate) => candidate.id === group.id);
}

export function addressGroupQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
  rbacSharingSupported: boolean,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "network-address-group",
      id,
      rbacSharingSupported,
    ],
    queryFn: async () => {
      const group = await getProjectVisibleAddressGroup(
        regionId!,
        projectId!,
        id,
        rbacSharingSupported,
      );
      if (!group) throw new Error("Address group was not found");
      return group;
    },
    enabled: !!regionId && !!projectId && !!id,
  });
}

export function networkAvailabilityZonesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "network-availability-zones"],
    queryFn: async () => {
      const data = await openstack<unknown>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/availability_zones",
      });

      return parseNeutronAvailabilityZones(data);
    },
    enabled: !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of networks
 */
export function networksQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "networks"],
    queryFn: async () => {
      const data = await fetchNetworkCatalog(regionId!);
      return data ? data.networks : [];
    },
    enabled: !!regionId,
  });
}

function fetchNetworkCatalog(
  regionId: string,
  kind: "all" | "external" = "all",
) {
  return openstack<{ networks: Network[] }>({
    regionId,
    serviceType: "network",
    serviceName: "neutron",
    path:
      kind === "external"
        ? withQuery("/v2.0/networks", { "router:external": "true" })
        : "/v2.0/networks",
  });
}

export function portNetworkCatalogQueryOptions(
  regionId: string,
  projectId: string,
) {
  return requiredNetworkCatalogQueryOptions(regionId, projectId, "port");
}

export function routerGatewayCatalogQueryOptions(
  regionId: string,
  projectId: string,
) {
  return requiredNetworkCatalogQueryOptions(regionId, projectId, "router");
}

function requiredNetworkCatalogQueryOptions(
  regionId: string,
  projectId: string,
  resource: "port" | "router",
) {
  const external = resource === "router";
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      external ? "external-networks" : "networks",
      `${resource}-catalog`,
    ],
    queryFn: async () => {
      const data = await fetchNetworkCatalog(regionId, external ? "external" : "all");
      if (!data) {
        throw new Error(`Could not load the ${resource} network catalog.`);
      }
      return data.networks;
    },
    retry: false,
  });
}

export function qosPoliciesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "network-qos-policies"],
    queryFn: () => listQosPolicyChoices({ regionId: regionId!, projectId: projectId! }),
    enabled: !!regionId && !!projectId,
  });
}

export function subnetPoolsQueryOptions(scope: NetworkSharingScope) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "subnetpools", "allocation-choices"],
    queryFn: () => listSubnetPoolChoices(scope),
    staleTime: 0,
    retry: false,
  });
}

export function addressScopeChoicesQueryOptions(scope: NetworkSharingScope) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "address-scopes", "pool-choices"],
    queryFn: () => listAddressScopeChoices(scope),
    staleTime: 0,
    retry: false,
  });
}

export function qosPolicyUsageQueryOptions(scope: NetworkSharingScope, policyId: string) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "network-qos-usage", policyId],
    queryFn: () => listProjectQosUsage(scope, policyId),
    retry: false,
  });
}

/** Networks owned by the active project. */
export function projectNetworksQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NeutronTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "project-networks",
      ...neutronTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return (await listProjectNeutronResourcesByTags(
          regionId!,
          projectId!,
          "network",
          tagFilter,
        )) as Network[];
      }
      const data = await openstack<{ networks: Network[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/networks", { project_id: projectId }),
      });

      return (data?.networks ?? []).filter(
        (network) =>
          network.project_id === projectId || network.tenant_id === projectId,
      );
    },
    enabled: !!regionId && !!projectId,
  });
}

/** External networks are read-only context for the project topology. */
export function externalNetworksQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "external-networks"],
    queryFn: async () => {
      const data = await fetchNetworkCatalog(regionId!, "external");
      return data?.networks ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

export function subnetsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "subnets"],
    queryFn: async () => {
      return (await fetchProjectSubnetCatalog(regionId!, projectId)) ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

async function fetchProjectSubnetCatalog(
  regionId: string,
  projectId: string | undefined,
) {
  const data = await openstack<{ subnets: Subnet[] }>({
    regionId,
    serviceType: "network",
    serviceName: "neutron",
    path: withQuery("/v2.0/subnets", { project_id: projectId }),
  });
  return data?.subnets?.filter(
    (subnet) => subnet.project_id === projectId || subnet.tenant_id === projectId,
  );
}

export function networkSubnetCatalogQueryOptions(
  regionId: string,
  projectId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "subnets", "network-catalog"],
    queryFn: async () => {
      const subnets = await fetchProjectSubnetCatalog(regionId, projectId);
      if (!subnets) throw new Error("Could not load the network subnet catalog.");
      return subnets;
    },
    retry: false,
  });
}

/** Subnets visible to the active project, including shared/RBAC networks. */
export function visibleSubnetsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "visible-subnets"],
    queryFn: async () => {
      const data = await openstack<{ subnets: Subnet[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/subnets",
      });

      return data?.subnets ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

export function networkSubnetsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  networkId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "network-subnets", networkId],
    queryFn: async () => {
      const data = await openstack<{ subnets: Subnet[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/subnets", { network_id: networkId }),
      });

      return data?.subnets ?? [];
    },
    enabled: !!regionId && !!projectId && !!networkId,
  });
}

export function networkIpAvailabilityQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  networkId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "network-ip-availability", networkId],
    queryFn: () => getNetworkIpAvailability(regionId!, projectId!, networkId),
    enabled: !!regionId && !!projectId && !!networkId,
  });
}

export function subnetQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "subnet", id],
    queryFn: async () => {
      const data = await openstack<{ subnet: Subnet }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/subnets/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });
      if (!data) throw new Error("Subnet not found");
      return data.subnet;
    },
    enabled: !!regionId && !!projectId && !!id,
  });
}

export function routersQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NeutronTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "routers",
      ...neutronTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return (await listProjectNeutronResourcesByTags(
          regionId!,
          projectId!,
          "router",
          tagFilter,
        )) as Router[];
      }
      const data = await openstack<{ routers: Router[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/routers", { project_id: projectId }),
      });

      return data?.routers ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

export function routerQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "router", id],
    queryFn: async () => {
      const data = await openstack<{ router: Router }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/routers/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });
      if (!data) throw new Error("Router not found");
      return data.router;
    },
    enabled: !!regionId && !!projectId && !!id,
  });
}

export function routerPortsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  routerId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "router-ports", routerId],
    queryFn: async () => {
      const data = await openstack<{ ports: Port[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/ports", { device_id: routerId }),
      });
      return data?.ports ?? [];
    },
    enabled: !!regionId && !!projectId && !!routerId,
  });
}

export function routerConntrackHelpersQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  routerId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "router-conntrack-helpers", routerId],
    queryFn: () =>
      listProjectRouterConntrackHelpers(regionId!, projectId!, routerId),
    enabled: !!regionId && !!projectId && !!routerId,
  });
}

/**
 * Query options for fetching a single network by ID
 */
export function networkQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "network", id],
    queryFn: async () => {
      const data = await openstack<{ network: Network }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/networks/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Network not found");
      }

      return data.network;
    },
    enabled: !!id && !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of ports
 */
export function portsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NeutronTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "ports",
      ...neutronTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return (await listProjectNeutronResourcesByTags(
          regionId!,
          projectId!,
          "port",
          tagFilter,
        )) as Port[];
      }
      const data = await openstack<{ ports: Port[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/ports", { project_id: projectId }),
      });

      if (!data) {
        return [];
      }

      return data.ports;
    },
    enabled: !!regionId && !!projectId,
  });
}

export function floatingIpsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NeutronTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "floating-ips",
      ...neutronTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return (await listProjectNeutronResourcesByTags(
          regionId!,
          projectId!,
          "floating-ip",
          tagFilter,
        )) as FloatingIp[];
      }
      const data = await openstack<{ floatingips: FloatingIp[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/floatingips", { project_id: projectId }),
      });

      return data?.floatingips ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

export function floatingIpQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "floating-ip", id],
    queryFn: async () => {
      const data = await openstack<{ floatingip: FloatingIp }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/floatingips/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });
      if (!data) throw new Error("Floating IP not found");
      return data.floatingip;
    },
    enabled: !!regionId && !!projectId && !!id,
  });
}

export function floatingIpPortForwardingsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  floatingIpId: string,
) {
  return queryOptions<FloatingIpPortForwarding[]>({
    queryKey: [
      regionId,
      projectId,
      "floating-ip-port-forwardings",
      floatingIpId,
    ],
    queryFn: () =>
      listProjectFloatingIpPortForwardings(regionId!, projectId!, floatingIpId),
    enabled: !!regionId && !!projectId && !!floatingIpId,
  });
}

/**
 * Query options for fetching a single port by ID
 */
export function portQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "port", id],
    queryFn: async () => {
      const data = await openstack<{ port: Port }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/ports/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Port not found");
      }

      return data.port;
    },
    enabled: !!id && !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of security groups
 */
export function securityGroupsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NeutronTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "security-groups",
      ...neutronTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return (await listProjectNeutronResourcesByTags(
          regionId!,
          projectId!,
          "security-group",
          tagFilter,
        )) as SecurityGroup[];
      }
      const data = await openstack<{ security_groups: SecurityGroup[] }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: withQuery("/v2.0/security-groups", { project_id: projectId }),
      });

      if (!data) {
        return [];
      }

      return data.security_groups;
    },
    enabled: !!regionId && !!projectId,
  });
}

export function portSecurityGroupChoicesQueryOptions(regionId: string, projectId: string) {
  return queryOptions({
    queryKey: [regionId, projectId, "security-groups", "port-choices"],
    queryFn: () => listPortSecurityGroupChoices({ regionId, projectId }),
    retry: false,
  });
}

export function defaultSecurityGroupRulesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "default-security-group-rules"],
    queryFn: async () => {
      const data = await openstack<{
        default_security_group_rules: DefaultSecurityGroupRule[];
      }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/default-security-group-rules",
      });

      return data?.default_security_group_rules ?? [];
    },
    enabled: !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching a single security group by ID
 */
export function securityGroupQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "security-group", id],
    queryFn: async () => {
      const data = await openstack<{ security_group: SecurityGroup }>({
        regionId: regionId!,
        serviceType: "network",
        serviceName: "neutron",
        path: `/v2.0/security-groups/${encodeURIComponent(id)}`,
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Security group not found");
      }

      return data.security_group;
    },
    enabled: !!id && !!regionId && !!projectId,
  });
}
