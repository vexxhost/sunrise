"use client";

import { useEffect, useMemo, useRef, type ComponentProps } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { GitBranch } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { SubnetDetailActions } from "@/components/Network/SubnetDetailActions";
import { SubnetPoolReference } from "@/components/Network/SubnetPoolReference";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { isRouterInterfacePort } from "@/lib/openstack/neutron-topology";
import {
  networkSubnetHref,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
import type { Port, Router, Subnet } from "@/types/openstack";

const subnetName = (subnet: Subnet) => subnet.name || subnet.id;

type SubnetActionScope = Omit<
  ComponentProps<typeof SubnetDetailActions>,
  "subnet" | "routerInterfaces"
>;

type SubnetRow = {
  id: string;
  subnet: Subnet;
  pool?: SubnetPoolChoice;
  loadingPool: boolean;
  interfaces: Port[];
  routersById: ReadonlyMap<string, Router>;
  actions: SubnetActionScope | null;
};

const subnetLayout: CompactTableLayout<SubnetRow> = {
  breakpoint: "wide",
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "cidr", label: "CIDR", widthClassName: "w-36" },
  getRowLabel: ({ subnet }) => subnetName(subnet),
  fullWidthDetails: ["pool", "pools", "dns", "routers", "actions"],
};

function SubnetRouters({
  interfaces,
  routersById,
}: {
  interfaces: Port[];
  routersById: ReadonlyMap<string, Router>;
}) {
  const routerIds = [...new Set(interfaces.map((port) => port.device_id))];
  if (!routerIds.length) return "No router reported";

  return (
    <ul className="space-y-1">
      {routerIds.map((id) => {
        const router = routersById.get(id);
        return (
          <li key={id}>
            {router ? (
              <ResourceLink
                href={resourceDetailHref("router", id)}
                prefetch={false}
                className="line-clamp-2 wrap-anywhere in-data-[layout=compact]:line-clamp-none"
                title={router.name || id}
              >
                {router.name || id}
              </ResourceLink>
            ) : (
              <code
                className="text-xs text-muted-foreground"
                title="Router name unavailable"
              >
                {id}
              </code>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// TanStack renders each cell as a component. Keep its type stable while metadata loads.
const subnetColumns: ColumnDef<SubnetRow>[] = [
  {
    id: "name",
    header: "Name",
    cell: ({
      row: {
        original: { subnet },
      },
    }) => (
      <ResourceLink
        href={networkSubnetHref(subnet.network_id, subnet.id)}
        prefetch={false}
        scroll={false}
        className="line-clamp-2 w-fit min-w-0 max-w-56 in-data-[layout=compact]:max-w-none in-data-[layout=compact]:line-clamp-none in-data-[compact-preview=true]:line-clamp-3"
        title={subnetName(subnet)}
      >
        {subnetName(subnet)}
      </ResourceLink>
    ),
  },
  {
    id: "cidr",
    header: "CIDR",
    cell: ({ row }) => (
      <code className="text-xs">{row.original.subnet.cidr}</code>
    ),
  },
  {
    id: "pool",
    header: "Subnet pool",
    cell: ({
      row: {
        original: { subnet, pool, loadingPool },
      },
    }) => (
      <div className="max-w-44 text-xs text-muted-foreground in-data-[layout=compact]:max-w-none">
        <SubnetPoolReference
          poolId={subnet.subnetpool_id}
          pool={pool}
          loading={loadingPool}
        />
      </div>
    ),
  },
  {
    id: "pools",
    header: "Allocation pools",
    cell: ({
      row: {
        original: {
          subnet: { allocation_pools: pools },
        },
      },
    }) =>
      pools.length ? (
        <ul className="max-w-56 space-y-1 font-mono text-xs in-data-[layout=compact]:max-w-none">
          {pools.map(({ start, end }) => (
            <li key={`${start}-${end}`}>
              {start} - {end}
            </li>
          ))}
        </ul>
      ) : (
        "None"
      ),
  },
  {
    id: "dns",
    header: "DNS servers",
    cell: ({
      row: {
        original: {
          subnet: { dns_nameservers: servers },
        },
      },
    }) =>
      servers.length ? (
        <ul className="space-y-1 font-mono text-xs">
          {servers.map((server) => (
            <li key={server}>{server}</li>
          ))}
        </ul>
      ) : (
        "Default"
      ),
  },
  {
    id: "routers",
    header: "Routers",
    cell: ({
      row: {
        original: { interfaces, routersById },
      },
    }) => (
      <div className="max-w-48 in-data-[layout=compact]:max-w-none">
        <SubnetRouters interfaces={interfaces} routersById={routersById} />
      </div>
    ),
  },
  {
    id: "dhcp",
    header: "DHCP",
    cell: ({ row }) => (
      <span className="whitespace-nowrap">
        {row.original.subnet.enable_dhcp ? "Enabled" : "Disabled"}
      </span>
    ),
  },
  {
    id: "publication",
    header: "External DNS",
    cell: ({
      row: {
        original: {
          subnet: { dns_publish_fixed_ip: published },
        },
      },
    }) =>
      published === undefined
        ? "Not reported"
        : published
          ? "Published"
          : "Not published",
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({
      row: {
        original: { subnet, interfaces, actions },
      },
    }) =>
      actions ? (
        <SubnetDetailActions
          {...actions}
          routerInterfaces={interfaces}
          subnet={subnet}
        />
      ) : (
        <span className="text-xs text-muted-foreground">Read-only</span>
      ),
  },
];

export function NetworkSubnetsSection({
  subnets,
  selectedSubnetId,
  ports,
  routers,
  subnetPoolsById,
  showSubnetPools,
  loadingSubnetPools,
  subnetDnsPublishSupport,
  regionId,
  projectId,
}: {
  subnets: Subnet[];
  selectedSubnetId?: string;
  ports: Port[];
  routers: Router[];
  subnetPoolsById: ReadonlyMap<string, SubnetPoolChoice>;
  showSubnetPools: boolean;
  loadingSubnetPools: boolean;
  subnetDnsPublishSupport: OpenStackFeatureSupport;
  regionId: string;
  projectId: string;
}) {
  const section = useRef<HTMLElement>(null);
  const currentSubnetId = subnets.find(
    (subnet) => subnet.id === selectedSubnetId,
  )?.id;
  const showExternalDns =
    subnetDnsPublishSupport.status !== "unsupported" ||
    subnets.some((subnet) => subnet.dns_publish_fixed_ip !== undefined);

  useEffect(() => {
    if (!currentSubnetId) return;
    const row = Array.from(
      section.current?.querySelectorAll<HTMLTableRowElement>(
        'tr[aria-current="true"]',
      ) ?? [],
    ).find((element) => element.getClientRects().length > 0);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentSubnetId]);

  const interfacesBySubnet = useMemo(() => {
    const bySubnet = new Map<string, Port[]>();
    for (const port of ports) {
      if (!port.device_id || !isRouterInterfacePort(port)) continue;
      for (const subnetId of new Set(
        port.fixed_ips.map(({ subnet_id }) => subnet_id),
      )) {
        const interfaces = bySubnet.get(subnetId);
        if (interfaces) interfaces.push(port);
        else bySubnet.set(subnetId, [port]);
      }
    }
    return bySubnet;
  }, [ports]);
  const routersById = useMemo(
    () => new Map(routers.map((router) => [router.id, router])),
    [routers],
  );

  const columns = useMemo(
    () =>
      subnetColumns.filter(
        ({ id }) =>
          (id !== "pool" || showSubnetPools) &&
          (id !== "publication" || showExternalDns),
      ),
    [showExternalDns, showSubnetPools],
  );
  const rows = useMemo<SubnetRow[]>(() => {
    const actionScope = {
      projectId,
      regionId,
      routers,
      subnetDnsPublishSupport,
    };
    return subnets.map((subnet) => ({
      id: subnet.id,
      subnet,
      pool: subnetPoolsById.get(subnet.subnetpool_id?.toLowerCase() ?? ""),
      loadingPool: loadingSubnetPools,
      interfaces: interfacesBySubnet.get(subnet.id) ?? [],
      routersById,
      actions: neutronResourceOwnedByProject(subnet, projectId)
        ? actionScope
        : null,
    }));
  }, [
    interfacesBySubnet,
    loadingSubnetPools,
    projectId,
    regionId,
    routers,
    routersById,
    subnetDnsPublishSupport,
    subnetPoolsById,
    subnets,
  ]);

  return (
    <section
      ref={section}
      aria-labelledby="network-subnets-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <GitBranch className="size-4 text-muted-foreground" />
        <h3 id="network-subnets-heading" className="text-sm font-semibold">
          Subnets
        </h3>
        <Badge variant="outline">{subnets.length}</Badge>
      </div>
      <RelatedResourcesTable
        key={currentSubnetId}
        columns={columns}
        data={rows}
        layout={{
          ...subnetLayout,
          defaultExpandedRowId: currentSubnetId,
        }}
        currentRowId={currentSubnetId}
        emptyIcon={GitBranch}
        emptyMessage="No address space has been defined for this network."
        resourceName="subnet"
      />
    </section>
  );
}
