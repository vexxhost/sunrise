"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { z } from "zod";
import {
  EthernetPort,
  Globe2,
  Network as NetworkIcon,
  Router as RouterIcon,
  ShieldCheck,
} from "lucide-react";

import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { DataTableHeader } from "@/components/DataTable/Header";
import {
  AllocateFloatingIpAction,
  CreateNetworkAction,
  CreatePortAction,
  CreateRouterAction,
  CreateSecurityGroupAction,
} from "@/components/Network/NetworkingCreateActions";
import { NetworkViewNav } from "@/components/Network/NetworkViewNav";
import { NetworkCatalogStatus } from "@/components/Network/NetworkCatalogStatus";
import {
  COMPACT_NETWORK_LAYOUT,
  NetworkTableStatus,
  networkTableName,
  portTableName,
} from "@/components/Network/NetworkTableCells";
import { Badge } from "@/components/ui/badge";
import {
  floatingIpsQueryOptions,
  networkSubnetCatalogQueryOptions,
  portNetworkCatalogQueryOptions,
  portsQueryOptions,
  projectNetworksQueryOptions,
  routerGatewayCatalogQueryOptions,
  routersQueryOptions,
  securityGroupsQueryOptions,
} from "@/hooks/queries/useNetworks";
import type {
  FloatingIp,
  Network,
  Port,
  Router,
  SecurityGroup,
} from "@/types/openstack";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  dnsRecordsForAddressHref,
  resourceDetailHref,
  zoneRecordsetsHref,
} from "@/lib/resource-detail-paths";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { listFloatingIpDnsSummariesAction } from "@/lib/openstack/floating-ip-dns-actions";
import {
  neutronPortHardwareOffloadTypeLabel,
  neutronPortNumaAffinityPolicyLabel,
} from "@/lib/openstack/neutron-port-placement";
import { neutronPortVnicTypeLabel } from "@/lib/openstack/neutron-port-vnic-types";
import { routerExternalGateways } from "@/lib/openstack/neutron-router-gateways";
import { NeutronTagFilterControl } from "@/components/Network/NeutronTagFilter";
import {
  NeutronResourceTagList,
  type NeutronTaggableResourceType,
} from "@/components/Network/NeutronResourceTag";
import type { NeutronTagFilter } from "@/lib/openstack/neutron-tag-filters";

interface NetworkingTableProps {
  projectId: string;
  regionId: string;
  initiallyOpen?: boolean;
  tagFilter?: NeutronTagFilter;
  tagFilterError?: string;
  tagSupport: OpenStackFeatureSupport;
}

const TAG_FILTER_VISIBLE_COLUMNS = ["tags"];
const ipv4 = z.ipv4();

function StateBadge({ active, label }: { active: boolean; label: string }) {
  return <Badge variant={active ? "secondary" : "outline"}>{label}</Badge>;
}

function neutronTagColumn<T extends { tags?: string[] }>(
  resourceType: NeutronTaggableResourceType,
  support: OpenStackFeatureSupport,
) {
  return {
    id: "tags",
    accessorFn: (resource) => (resource.tags ?? []).join("\n"),
    header: "Tags",
    cell: ({ row }) => {
      const tags = row.original.tags ?? [];
      if (tags.length === 0) {
        return <span className="text-muted-foreground">None</span>;
      }
      return (
        <NeutronResourceTagList
          resourceType={resourceType}
          support={support}
          tags={tags}
        />
      );
    },
    meta: { fieldType: "string", visible: false },
  } satisfies ColumnDef<T>;
}

function TableIntro({
  action,
  children,
}: {
  action: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}

type NetworkListRow = Network & {
  subnetDetails: { id: string; name?: string; cidr?: string }[];
};

export function NetworksTableClient({
  availabilityZoneSupport,
  dnsIntegrationSupport,
  mtuSupport,
  projectId,
  regionId,
  initiallyOpen = false,
  portSecuritySupport,
  qosSupport,
  tagFilter,
  tagFilterError,
  tagSupport,
  vlanTransparencySupport,
}: NetworkingTableProps & {
  availabilityZoneSupport: OpenStackFeatureSupport;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  mtuSupport: OpenStackFeatureSupport;
  portSecuritySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  vlanTransparencySupport: OpenStackFeatureSupport;
}) {
  const networks = useSuspenseQuery(
    projectNetworksQueryOptions(regionId, projectId, tagFilter),
  );
  const subnets = useQuery(
    networkSubnetCatalogQueryOptions(regionId, projectId),
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const networkRows = useMemo<NetworkListRow[]>(() => {
    const catalog = new Map(
      subnets.data?.map((subnet) => [subnet.id.toLowerCase(), subnet]),
    );
    return networks.data.map((network) => ({
      ...network,
      subnetDetails: network.subnets.map((id) => {
        const subnet = catalog.get(id.toLowerCase());
        return { id, name: subnet?.name?.trim(), cidr: subnet?.cidr };
      }),
    }));
  }, [networks.data, subnets.data]);
  const columns = useMemo<ColumnDef<NetworkListRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("network", row.original.id)}
            value={networkTableName(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: { fieldType: "string", visible: true, idResourceKind: "network" },
      },
      {
        id: "subnets",
        accessorFn: ({ subnetDetails }) =>
          subnetDetails.map(({ id, cidr }) => cidr || id).join(" "),
        header: "Subnets",
        cell: ({ row }) => (
          <div className="min-w-0 space-y-1 wrap-anywhere">
            {row.original.subnetDetails.length ? (
              row.original.subnetDetails.map(({ id, name, cidr }) => (
                <div key={id} className="text-xs">
                  {name || cidr || id}
                  {name && cidr ? (
                    <span className="hidden font-mono text-muted-foreground in-data-[layout=compact]:block">
                      {cidr}
                    </span>
                  ) : null}
                </div>
              ))
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </div>
        ),
        meta: {
          fieldType: "string",
          visible: true,
          filterValue: ({ subnetDetails }) =>
            subnetDetails.flatMap(({ id, name, cidr }) => [id, name, cidr]),
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <NetworkTableStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "admin_state_up",
        header: "Admin state",
        cell: ({ row }) => (
          <StateBadge
            active={row.original.admin_state_up}
            label={row.original.admin_state_up ? "Up" : "Down"}
          />
        ),
        meta: { fieldType: "boolean", visible: true },
      },
      {
        accessorKey: "mtu",
        header: "MTU",
        meta: { fieldType: "number", visible: true },
      },
      ...(vlanTransparencySupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "vlan_transparent",
              header: "VLAN transparent",
              cell: ({ row }: { row: { original: Network } }) =>
                row.original.vlan_transparent == null
                  ? "Not reported"
                  : row.original.vlan_transparent
                    ? "Enabled"
                    : "Disabled",
              meta: { fieldType: "boolean", visible: false },
            } satisfies ColumnDef<NetworkListRow>,
          ]),
      ...(dnsIntegrationSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "dns_domain",
              header: "DNS domain",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<NetworkListRow>,
          ]),
      ...(portSecuritySupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "port_security_enabled",
              header: "Port security",
              cell: ({ row }: { row: { original: Network } }) =>
                row.original.port_security_enabled ? "Enabled" : "Disabled",
              meta: { fieldType: "boolean", visible: false },
            } satisfies ColumnDef<NetworkListRow>,
          ]),
      ...(qosSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "qos_policy_id",
              header: "QoS policy ID",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<NetworkListRow>,
          ]),
      {
        accessorKey: "description",
        header: "Description",
        meta: { fieldType: "string", visible: false },
      },
      ...(tagSupport.status === "unsupported"
        ? []
        : [neutronTagColumn<NetworkListRow>("network", tagSupport)]),
    ],
    [
      dnsIntegrationSupport.status,
      portSecuritySupport.status,
      qosSupport.status,
      tagSupport,
      vlanTransparencySupport.status,
    ],
  );

  return (
    <>
      <DataTableHeader
        resourceName="network"
        headingRef={heading}
        actions={
          <CreateNetworkAction
            projectId={projectId}
            regionId={regionId}
            initiallyOpen={initiallyOpen}
            availabilityZoneSupport={availabilityZoneSupport}
            dnsIntegrationSupport={dnsIntegrationSupport}
            mtuSupport={mtuSupport}
            portSecuritySupport={portSecuritySupport}
            qosSupport={qosSupport}
            vlanTransparencySupport={vlanTransparencySupport}
          />
        }
      />
      <NetworkViewNav current="owned" />
      {subnets.isError && (
        <div className="mb-3">
          <NetworkCatalogStatus
            catalog={subnets}
            resource="subnet"
            onRetryFocus={() => heading.current?.focus({ preventScroll: true })}
          />
        </div>
      )}
      <DataTable
        compactLayout={COMPACT_NETWORK_LAYOUT}
        additionalFilters={
          <NeutronTagFilterControl
            filter={tagFilter}
            initialError={tagFilterError}
            support={tagSupport}
          />
        }
        columns={columns}
        data={networkRows}
        emptyIcon={NetworkIcon}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(network) => network.id}
        isRefetching={networks.isRefetching || subnets.isRefetching}
        paginationResetKey={String(networks.dataUpdatedAt)}
        refetch={() => {
          void Promise.all([networks.refetch(), subnets.refetch()]);
        }}
        resourceName="network"
      />
    </>
  );
}

type RouterListRow = Router & {
  gateways: { networkId: string; label: string; snat: boolean }[];
};

const compactRouterLayout: CompactTableLayout<RouterListRow> = {
  ...COMPACT_NETWORK_LAYOUT,
  fullWidthDetails: ["gateway", "description", "tags"],
};

export function RoutersTableClient({
  availabilityZoneSupport,
  canManageAdminOnlyRouterSettings,
  defaultRouteBfdSupport,
  defaultRouteEcmpSupport,
  projectId,
  regionId,
  initiallyOpen = false,
  tagFilter,
  tagFilterError,
  tagSupport,
}: NetworkingTableProps & {
  availabilityZoneSupport: OpenStackFeatureSupport;
  canManageAdminOnlyRouterSettings: boolean;
  defaultRouteBfdSupport: OpenStackFeatureSupport;
  defaultRouteEcmpSupport: OpenStackFeatureSupport;
}) {
  const routers = useSuspenseQuery(
    routersQueryOptions(regionId, projectId, tagFilter),
  );
  const externalNetworks = useQuery(
    routerGatewayCatalogQueryOptions(regionId, projectId),
  );
  const intro = useRef<HTMLSpanElement>(null);
  const routerRows = useMemo<RouterListRow[]>(() => {
    const names = new Map(
      externalNetworks.data?.map((network) => [
        network.id.toLowerCase(),
        network.name?.trim(),
      ]),
    );
    return routers.data.map((router) => ({
      ...router,
      gateways: routerExternalGateways(router).map((gateway) => ({
        networkId: gateway.network_id,
        label: names.get(gateway.network_id.toLowerCase()) || gateway.network_id,
        snat: Boolean(gateway.enable_snat),
      })),
    }));
  }, [externalNetworks.data, routers.data]);
  const columns = useMemo<ColumnDef<RouterListRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("router", row.original.id)}
            value={networkTableName(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: { fieldType: "string", visible: true, idResourceKind: "router" },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <NetworkTableStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "gateway",
        accessorFn: ({ gateways }) =>
          gateways.length ? `${gateways[0].label} ${gateways.length}` : "",
        header: "External gateway",
        cell: ({ row }) => {
          const { gateways } = row.original;
          const primary = gateways[0];
          if (!primary)
            return <span className="text-muted-foreground">Not connected</span>;
          return (
            <span className="flex flex-wrap items-center gap-2">
              <ResourceNameCell
                href={resourceDetailHref("network", primary.networkId)}
                value={primary.label}
              />
              {gateways.length > 1 ? (
                <Badge variant="outline">
                  <span aria-hidden="true">+{gateways.length - 1}</span>
                  <span className="sr-only">
                    {gateways.length - 1} additional{" "}
                    {gateways.length === 2 ? "gateway" : "gateways"}
                  </span>
                </Badge>
              ) : null}
            </span>
          );
        },
        meta: {
          fieldType: "string",
          visible: true,
          filterValue: ({ gateways }) =>
            gateways.flatMap(({ label, networkId }) => [label, networkId]),
        },
      },
      {
        id: "snat",
        accessorFn: ({ gateways }) => gateways[0]?.snat ?? false,
        header: "SNAT",
        cell: ({ row }) =>
          row.original.gateways[0]?.snat ? "Enabled" : "Disabled",
        meta: { fieldType: "boolean", visible: true },
      },
      {
        accessorKey: "admin_state_up",
        header: "Admin state",
        cell: ({ row }) => (row.original.admin_state_up ? "Up" : "Down"),
        meta: { fieldType: "boolean", visible: false },
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { fieldType: "string", visible: false },
      },
      ...(tagSupport.status === "unsupported"
        ? []
        : [neutronTagColumn<RouterListRow>("router", tagSupport)]),
    ],
    [tagSupport],
  );

  return (
    <>
      <TableIntro
        action={
          <CreateRouterAction
            projectId={projectId}
            regionId={regionId}
            initiallyOpen={initiallyOpen}
            availabilityZoneSupport={availabilityZoneSupport}
            canManageAdminOnlyRouterSettings={canManageAdminOnlyRouterSettings}
            defaultRouteBfdSupport={defaultRouteBfdSupport}
            defaultRouteEcmpSupport={defaultRouteEcmpSupport}
          />
        }
      >
        <span ref={intro} tabIndex={-1}>
          Layer 3 routing, subnet interfaces, and external gateways.
        </span>
      </TableIntro>
      {externalNetworks.isError && (
        <div className="mb-3">
          <NetworkCatalogStatus
            catalog={externalNetworks}
            onRetryFocus={() => intro.current?.focus({ preventScroll: true })}
          />
        </div>
      )}
      <DataTable
        additionalFilters={
          <NeutronTagFilterControl
            filter={tagFilter}
            initialError={tagFilterError}
            support={tagSupport}
          />
        }
        columns={columns}
        compactLayout={compactRouterLayout}
        data={routerRows}
        emptyIcon={RouterIcon}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(router) => router.id}
        isRefetching={routers.isRefetching || externalNetworks.isRefetching}
        paginationResetKey={String(routers.dataUpdatedAt)}
        refetch={() => {
          void Promise.all([routers.refetch(), externalNetworks.refetch()]);
        }}
        resourceName="router"
      />
    </>
  );
}

type PortListRow = Port & { networkLabel: string };

const compactPortLayout: CompactTableLayout<PortListRow> = {
  ...COMPACT_NETWORK_LAYOUT,
  getRowLabel: portTableName,
  fullWidthDetails: ["network", "fixed_ips", "dns_name", "dns_domain", "tags"],
};

export function PortsTableClient({
  allowedAddressPairsSupport,
  dnsDomainPortsSupport,
  dnsIntegrationSupport,
  extraDhcpOptionsSupport,
  hardwareOffloadSupport,
  projectId,
  regionId,
  initiallyOpen = false,
  numaAffinitySupport,
  numaSocketSupport,
  portBindingSupport,
  portSecuritySupport,
  qosNetworkPolicySupport,
  qosSupport,
  rejectMulticastAddressPairs,
  securityGroupSupport,
  tagFilter,
  tagFilterError,
  tagSupport,
  trustedVifSupport,
  uplinkStatusPropagationSupport,
}: NetworkingTableProps & {
  allowedAddressPairsSupport: OpenStackFeatureSupport;
  dnsDomainPortsSupport: OpenStackFeatureSupport;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  extraDhcpOptionsSupport: OpenStackFeatureSupport;
  hardwareOffloadSupport: OpenStackFeatureSupport;
  numaAffinitySupport: OpenStackFeatureSupport;
  numaSocketSupport: OpenStackFeatureSupport;
  portBindingSupport: OpenStackFeatureSupport;
  portSecuritySupport: OpenStackFeatureSupport;
  qosNetworkPolicySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  rejectMulticastAddressPairs: boolean;
  securityGroupSupport: OpenStackFeatureSupport;
  trustedVifSupport: OpenStackFeatureSupport;
  uplinkStatusPropagationSupport: OpenStackFeatureSupport;
}) {
  const ports = useSuspenseQuery(
    portsQueryOptions(regionId, projectId, tagFilter),
  );
  const networks = useQuery(portNetworkCatalogQueryOptions(regionId, projectId));
  const intro = useRef<HTMLSpanElement>(null);
  const portRows = useMemo<PortListRow[]>(() => {
    const names = new Map(
      networks.data?.map((network) => [
        network.id.toLowerCase(),
        network.name?.trim(),
      ]),
    );
    return ports.data.map((port) => ({
      ...port,
      networkLabel: names.get(port.network_id.toLowerCase()) || port.network_id,
    }));
  }, [networks.data, ports.data]);
  const showUplinkStatusPropagation =
    uplinkStatusPropagationSupport.status !== "unsupported" ||
    ports.data.some((port) => port.propagate_uplink_status !== undefined);
  const showPortBinding =
    portBindingSupport.status !== "unsupported" ||
    ports.data.some((port) => port["binding:vnic_type"] !== undefined);
  const showHardwareOffload =
    hardwareOffloadSupport.status !== "unsupported" ||
    ports.data.some((port) => Boolean(port.hardware_offload_type));
  const showNumaAffinity =
    numaAffinitySupport.status !== "unsupported" ||
    ports.data.some((port) => port.numa_affinity_policy != null);
  const showTrustedVif =
    trustedVifSupport.status !== "unsupported" ||
    ports.data.some((port) => port.trusted != null);
  const columns = useMemo<ColumnDef<PortListRow>[]>(
    () => [
      {
        id: "name",
        accessorFn: portTableName,
        header: "Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("port", row.original.id)}
            value={portTableName(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: { fieldType: "string", visible: true, idResourceKind: "port" },
      },
      {
        id: "network",
        accessorKey: "networkLabel",
        header: "Network",
        cell: ({ row, getValue }) => (
          <ResourceNameCell
            href={resourceDetailHref("network", row.original.network_id)}
            value={String(getValue())}
          />
        ),
        meta: {
          fieldType: "string",
          visible: true,
          filterValue: (port) => [port.networkLabel, port.network_id],
        },
      },
      {
        id: "fixed_ips",
        accessorFn: (port) =>
          port.fixed_ips.map((fixedIp) => fixedIp.ip_address).join(" "),
        header: "Fixed IPs",
        cell: ({ row }) =>
          row.original.fixed_ips.length ? (
            row.original.fixed_ips.map((fixedIp) => (
              <div
                key={`${fixedIp.subnet_id}-${fixedIp.ip_address}`}
                className="text-xs"
              >
                {fixedIp.ip_address}
              </div>
            ))
          ) : (
            <span className="text-muted-foreground">None</span>
          ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <NetworkTableStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "device_owner",
        accessorFn: (port) =>
          port.device_owner || (port.device_id ? "Not reported" : "Unattached"),
        header: "Device owner",
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "mac_address",
        header: "MAC address",
        meta: { fieldType: "string", visible: false, monospace: true },
      },
      ...(showPortBinding
        ? [
            {
              id: "binding_vnic_type",
              accessorFn: (port) => port["binding:vnic_type"],
              header: "vNIC type",
              cell: ({ row }: { row: { original: Port } }) =>
                neutronPortVnicTypeLabel(row.original["binding:vnic_type"]),
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]
        : []),
      ...(showNumaAffinity
        ? [
            {
              id: "numa_affinity_policy",
              accessorFn: (port) => port.numa_affinity_policy,
              header: "NUMA affinity",
              cell: ({ row }: { row: { original: Port } }) =>
                neutronPortNumaAffinityPolicyLabel(
                  row.original.numa_affinity_policy,
                ),
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]
        : []),
      ...(showHardwareOffload
        ? [
            {
              id: "hardware_offload_type",
              accessorFn: (port) => port.hardware_offload_type,
              header: "Hardware offload",
              cell: ({ row }: { row: { original: Port } }) =>
                neutronPortHardwareOffloadTypeLabel(
                  row.original.hardware_offload_type,
                ),
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]
        : []),
      ...(showTrustedVif
        ? [
            {
              id: "trusted",
              accessorFn: (port) => port.trusted,
              header: "Trusted VIF",
              cell: ({ row }: { row: { original: Port } }) =>
                row.original.trusted == null
                  ? "Not reported"
                  : row.original.trusted
                    ? "Trusted"
                    : "Not trusted",
              meta: { fieldType: "boolean", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]
        : []),
      ...(dnsIntegrationSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "dns_name",
              header: "DNS name",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]),
      ...(dnsDomainPortsSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "dns_domain",
              header: "DNS domain",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]),
      ...(qosSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "qos_policy_id",
              header: "Direct QoS policy ID",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]),
      ...(qosNetworkPolicySupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "qos_network_policy_id",
              header: "Network QoS policy ID",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]),
      ...(showUplinkStatusPropagation
        ? [
            {
              id: "propagate_uplink_status",
              accessorFn: (port) => port.propagate_uplink_status,
              header: "Uplink status propagation",
              cell: ({ row }) =>
                row.original.propagate_uplink_status === undefined
                  ? "Not reported"
                  : row.original.propagate_uplink_status
                    ? "Enabled"
                    : "Disabled",
              meta: { fieldType: "boolean", visible: false },
            } satisfies ColumnDef<PortListRow>,
          ]
        : []),
      ...(tagSupport.status === "unsupported"
        ? []
        : [neutronTagColumn<PortListRow>("port", tagSupport)]),
    ],
    [
      dnsDomainPortsSupport.status,
      dnsIntegrationSupport.status,
      qosNetworkPolicySupport.status,
      qosSupport.status,
      showHardwareOffload,
      showNumaAffinity,
      showPortBinding,
      tagSupport,
      showTrustedVif,
      showUplinkStatusPropagation,
    ],
  );

  return (
    <>
      <TableIntro
        action={
          <CreatePortAction
            allowedAddressPairsSupport={allowedAddressPairsSupport}
            dnsDomainPortsSupport={dnsDomainPortsSupport}
            dnsIntegrationSupport={dnsIntegrationSupport}
            extraDhcpOptionsSupport={extraDhcpOptionsSupport}
            hardwareOffloadSupport={hardwareOffloadSupport}
            networkCatalog={networks}
            projectId={projectId}
            regionId={regionId}
            initiallyOpen={initiallyOpen}
            numaAffinitySupport={numaAffinitySupport}
            numaSocketSupport={numaSocketSupport}
            portBindingSupport={portBindingSupport}
            portSecuritySupport={portSecuritySupport}
            qosSupport={qosSupport}
            rejectMulticastAddressPairs={rejectMulticastAddressPairs}
            securityGroupSupport={securityGroupSupport}
            trustedVifSupport={trustedVifSupport}
            uplinkStatusPropagationSupport={uplinkStatusPropagationSupport}
          />
        }
      >
        <span ref={intro} tabIndex={-1}>
          Virtual interfaces connecting project resources to networks.
        </span>
      </TableIntro>
      {networks.isError && (
        <div className="mb-3">
          <NetworkCatalogStatus
            catalog={networks}
            onRetryFocus={() => intro.current?.focus({ preventScroll: true })}
          />
        </div>
      )}
      <DataTable
        additionalFilters={
          <NeutronTagFilterControl
            filter={tagFilter}
            initialError={tagFilterError}
            support={tagSupport}
          />
        }
        columns={columns}
        compactLayout={compactPortLayout}
        data={portRows}
        emptyIcon={EthernetPort}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(port) => port.id}
        isRefetching={ports.isRefetching || networks.isRefetching}
        paginationResetKey={String(ports.dataUpdatedAt)}
        refetch={() => {
          void Promise.all([ports.refetch(), networks.refetch()]);
        }}
        resourceName="port"
      />
    </>
  );
}

const floatingIpLabel = (ip: FloatingIp) =>
  ip.floating_ip_address.trim() || ip.id;

const compactFloatingIpLayout: CompactTableLayout<FloatingIp> = {
  primary: {
    id: "floating_ip_address",
    label: "Floating IP",
    includeInDetails: true,
  },
  secondary: { id: "status", label: "Status", widthClassName: "w-28" },
  getRowLabel: floatingIpLabel,
  fullWidthDetails: [
    "port_id",
    "description",
    "dns-records",
    "dns_name",
    "dns_domain",
    "tags",
  ],
};

export function FloatingIpsTableClient({
  designateAvailable,
  dnsIntegrationSupport,
  projectId,
  regionId,
  initiallyOpen = false,
  qosNetworkPolicySupport,
  qosSupport,
  tagFilter,
  tagFilterError,
  tagSupport,
}: NetworkingTableProps & {
  designateAvailable: boolean;
  dnsIntegrationSupport: OpenStackFeatureSupport;
  qosNetworkPolicySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
}) {
  const floatingIps = useSuspenseQuery(
    floatingIpsQueryOptions(regionId, projectId, tagFilter),
  );
  const [visibleFloatingIps, setVisibleFloatingIps] = useState<FloatingIp[]>(
    [],
  );
  const isDnsTarget = useCallback(
    (floatingIp: FloatingIp) =>
      normalizeMutationProjectId(
        floatingIp.project_id ?? floatingIp.tenant_id,
      ) === normalizeMutationProjectId(projectId) &&
      ipv4.safeParse(floatingIp.floating_ip_address).success,
    [projectId],
  );
  const addresses = [
    ...new Set(
      visibleFloatingIps
        .filter(isDnsTarget)
        .map(({ floating_ip_address }) => floating_ip_address),
    ),
  ].sort();
  const dns = useQuery({
    queryKey: [regionId, projectId, "floating-ip-dns", "summaries", addresses],
    queryFn: () =>
      listFloatingIpDnsSummariesAction({ projectId, regionId }, addresses),
    enabled: designateAvailable && addresses.length > 0,
    retry: false,
  });
  const columns = useMemo<ColumnDef<FloatingIp>[]>(
    () => [
      {
        accessorKey: "floating_ip_address",
        header: "Floating IP",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("floating-ip", row.original.id)}
            value={floatingIpLabel(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: {
          fieldType: "string",
          visible: true,
          idResourceKind: "floating-ip",
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-1">
            <NetworkTableStatus status={row.original.status} />
            <span className="hidden text-xs text-muted-foreground in-data-[layout=compact]:block">
              {row.original.port_id ? "Associated" : "Not associated"}
            </span>
          </div>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "fixed_ip_address",
        header: "Fixed IP",
        cell: ({ row }) => {
          const { fixed_ip_address: address, port_id: portId } = row.original;
          if (!address)
            return (
              <span className="text-muted-foreground">
                {portId ? "Not reported" : "Not associated"}
              </span>
            );
          return portId ? (
            <ResourceLink
              href={resourceDetailHref("port", portId)}
              className="font-mono"
              prefetch={false}
            >
              {address}
            </ResourceLink>
          ) : (
            <span className="font-mono">{address}</span>
          );
        },
        meta: { fieldType: "string", visible: true, monospace: true },
      },
      {
        accessorKey: "port_id",
        header: "Port ID",
        cell: ({ row }) =>
          row.original.port_id ? (
            <ResourceLink
              href={resourceDetailHref("port", row.original.port_id)}
              className="font-mono"
              prefetch={false}
            >
              {row.original.port_id}
            </ResourceLink>
          ) : (
            <span className="text-muted-foreground">None</span>
          ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { fieldType: "string", visible: true },
      },
      ...(designateAvailable
        ? [
            {
              id: "dns-records",
              header: "DNS records",
              enableSorting: false,
              meta: { fieldType: "string", visible: true },
              cell: ({ row }) => {
                if (!isDnsTarget(row.original)) return null;
                const address = row.original.floating_ip_address;
                const summary = dns.data?.find(
                  (item) => item.address === address,
                );
                if (dns.isError || summary?.unavailable) {
                  return (
                    <span className="text-muted-foreground">Unavailable</span>
                  );
                }
                if (!summary?.match) {
                  return (
                    <span className="text-muted-foreground">
                      {summary ? "None" : "Checking..."}
                    </span>
                  );
                }
                return (
                  <div className="space-y-0.5">
                    <ResourceNameCell
                      value={summary.match.name}
                      href={zoneRecordsetsHref(
                        summary.match.zoneId,
                        summary.match.id,
                      )}
                    />
                    {summary.more ? (
                      <ResourceLink
                        href={dnsRecordsForAddressHref(address)}
                        className="text-xs"
                      >
                        View all matches
                      </ResourceLink>
                    ) : null}
                  </div>
                );
              },
            } satisfies ColumnDef<FloatingIp>,
          ]
        : []),
      ...(dnsIntegrationSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "dns_name",
              header: "Allocation DNS name",
              cell: ({ row }) => row.original.dns_name || "-",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<FloatingIp>,
            {
              accessorKey: "dns_domain",
              header: "Allocation DNS domain",
              cell: ({ row }) => row.original.dns_domain || "-",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<FloatingIp>,
          ]),
      ...(qosSupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "qos_policy_id",
              header: "Direct QoS policy ID",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<FloatingIp>,
          ]),
      ...(qosNetworkPolicySupport.status === "unsupported"
        ? []
        : [
            {
              accessorKey: "qos_network_policy_id",
              header: "Network QoS policy ID",
              meta: { fieldType: "string", visible: false },
            } satisfies ColumnDef<FloatingIp>,
          ]),
      ...(tagSupport.status === "unsupported"
        ? []
        : [neutronTagColumn<FloatingIp>("floating-ip", tagSupport)]),
    ],
    [
      designateAvailable,
      dns.data,
      dns.isError,
      dnsIntegrationSupport.status,
      isDnsTarget,
      qosNetworkPolicySupport.status,
      qosSupport.status,
      tagSupport,
    ],
  );

  return (
    <>
      <TableIntro
        action={
          <AllocateFloatingIpAction
            dnsIntegrationSupport={dnsIntegrationSupport}
            projectId={projectId}
            regionId={regionId}
            initiallyOpen={initiallyOpen}
            qosSupport={qosSupport}
          />
        }
      >
        Public addresses allocated to the active project.
      </TableIntro>
      <DataTable
        additionalFilters={
          <NeutronTagFilterControl
            filter={tagFilter}
            initialError={tagFilterError}
            support={tagSupport}
          />
        }
        columns={columns}
        compactLayout={compactFloatingIpLayout}
        data={floatingIps.data}
        emptyIcon={Globe2}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(floatingIp) => floatingIp.id}
        isRefetching={floatingIps.isRefetching || dns.isRefetching}
        onPageRowsChange={
          designateAvailable ? setVisibleFloatingIps : undefined
        }
        refetch={() => {
          void floatingIps.refetch();
          if (designateAvailable && addresses.length) void dns.refetch();
        }}
        resourceName="floating IP"
      />
    </>
  );
}

const securityGroupName = (group: SecurityGroup) => group.name.trim() || group.id;

const compactSecurityGroupLayout: CompactTableLayout<SecurityGroup> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "rules", label: "Rules", widthClassName: "w-20" },
  getRowLabel: securityGroupName,
  fullWidthDetails: ["description", "tags"],
};

export function SecurityGroupsTableClient({
  projectId,
  regionId,
  initiallyOpen = false,
  statefulSupport,
  tagFilter,
  tagFilterError,
  tagSupport,
}: NetworkingTableProps & { statefulSupport: OpenStackFeatureSupport }) {
  const groups = useSuspenseQuery(
    securityGroupsQueryOptions(regionId, projectId, tagFilter),
  );
  const hasReportedStateful = groups.data.some(
    (group) => group.stateful !== undefined,
  );
  const columns = useMemo<ColumnDef<SecurityGroup>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("security-group", row.original.id)}
            value={securityGroupName(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: {
          fieldType: "string",
          visible: true,
          idResourceKind: "security-group",
        },
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "rules",
        accessorFn: (group) => group.security_group_rules.length,
        header: "Rules",
        meta: { fieldType: "number", visible: true },
      },
      ...(statefulSupport.status === "unsupported" && !hasReportedStateful
        ? []
        : [
            {
              id: "stateful",
              accessorFn: (group: SecurityGroup) =>
                group.stateful === undefined
                  ? "Not reported"
                  : group.stateful
                    ? "Stateful"
                    : "Stateless",
              header: "Connection tracking",
              meta: { fieldType: "string" as const, visible: true },
            },
          ]),
      {
        accessorKey: "created_at",
        header: "Age",
        meta: { fieldType: "date", dateDisplay: "age", visible: false },
      },
      ...(tagSupport.status === "unsupported"
        ? []
        : [neutronTagColumn<SecurityGroup>("security-group", tagSupport)]),
    ],
    [hasReportedStateful, statefulSupport.status, tagSupport],
  );

  return (
    <>
      <TableIntro
        action={
          <CreateSecurityGroupAction
            projectId={projectId}
            regionId={regionId}
            initiallyOpen={initiallyOpen}
            statefulSupport={statefulSupport}
          />
        }
      >
        Ingress and egress policy applied to project ports.
      </TableIntro>
      <DataTable
        additionalFilters={
          <NeutronTagFilterControl
            filter={tagFilter}
            initialError={tagFilterError}
            support={tagSupport}
          />
        }
        columns={columns}
        compactLayout={compactSecurityGroupLayout}
        data={groups.data}
        emptyIcon={ShieldCheck}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(group) => group.id}
        isRefetching={groups.isRefetching}
        refetch={() => {
          void groups.refetch();
        }}
        resourceName="security group"
      />
    </>
  );
}
