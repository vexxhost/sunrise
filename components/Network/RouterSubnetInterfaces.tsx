"use client";

import { useMemo, type ComponentProps } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Cable } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { AttachedNetworkAddressScopes } from "@/components/Network/AttachedNetworkAddressScopes";
import { DisconnectRouterInterfaceAction } from "@/components/Network/RouterDetailActions";
import type { NetworkAddressScopeReference } from "@/lib/openstack/neutron-address-scope-actions";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import {
  routerSubnetInterfaces,
  type RouterSubnetInterface,
} from "@/lib/openstack/neutron-router-interfaces";
import { networkSubnetHref } from "@/lib/resource-detail-paths";
import type { Port, Subnet } from "@/types/openstack";

type AddressScopeProps = ComponentProps<typeof AttachedNetworkAddressScopes>;
type RouterInterfaceRow = RouterSubnetInterface & {
  label: string;
  subnet?: Subnet;
  addressScope: AddressScopeProps;
  disconnect?: ComponentProps<typeof DisconnectRouterInterfaceAction>;
};

const interfaceLayout: CompactTableLayout<RouterInterfaceRow> = {
  primary: { id: "subnet", label: "Subnet", includeInDetails: true },
  secondary: { id: "address", label: "Address", widthClassName: "w-36" },
  getRowLabel: ({ label, addresses }) =>
    addresses.length ? `${label} (${addresses[0]})` : label,
  fullWidthDetails: ["portId", "scope", "actions"],
};

// Metadata requests update row props without replacing the mounted action cells.
const interfaceColumns: ColumnDef<RouterInterfaceRow>[] = [
  {
    id: "subnet",
    header: "Subnet",
    cell: ({
      row: {
        original: { subnet, label },
      },
    }) =>
      subnet ? (
        <ResourceNameCell
          href={networkSubnetHref(subnet.network_id, subnet.id)}
          value={label}
        />
      ) : (
        <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
          {label}
        </span>
      ),
  },
  {
    id: "address",
    header: "Address",
    cell: ({
      row: {
        original: { addresses },
      },
    }) =>
      addresses.length ? (
        <ul className="space-y-1 font-mono text-xs wrap-anywhere">
          {addresses.map((address) => (
            <li key={address}>{address}</li>
          ))}
        </ul>
      ) : (
        "Not reported"
      ),
  },
  {
    accessorKey: "portId",
    header: "Port",
    meta: { idResourceKind: "port" },
  },
  {
    id: "scope",
    header: "Address scopes",
    cell: ({
      row: {
        original: { addressScope },
      },
    }) =>
      addressScope.families.length ? (
        <AttachedNetworkAddressScopes {...addressScope} />
      ) : (
        "Not reported"
      ),
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({
      row: {
        original: { disconnect },
      },
    }) =>
      disconnect ? (
        <DisconnectRouterInterfaceAction {...disconnect} />
      ) : (
        <span className="text-xs text-muted-foreground">Read-only</span>
      ),
  },
];

export function RouterSubnetInterfaces({
  ports,
  subnets,
  addressScopes,
  networkScopes,
  routerOwned,
  routerId,
  projectId,
  regionId,
}: {
  ports: Port[];
  subnets: Subnet[];
  addressScopes: Omit<AddressScopeProps, "network" | "families">;
  networkScopes: ReadonlyMap<string, NetworkAddressScopeReference>;
  routerOwned: boolean;
  routerId: string;
  projectId: string;
  regionId: string;
}) {
  const interfaces = useMemo(() => routerSubnetInterfaces(ports), [ports]);
  const subnetsById = useMemo(
    () => new Map(subnets.map((subnet) => [subnet.id, subnet])),
    [subnets],
  );
  const rows: RouterInterfaceRow[] = interfaces.map((attachment) => {
    const candidate = attachment.subnetId
      ? subnetsById.get(attachment.subnetId)
      : undefined;
    const subnet =
      candidate?.network_id === attachment.networkId ? candidate : undefined;
    return {
      ...attachment,
      subnet,
      label:
        subnet?.name?.trim() ||
        subnet?.cidr ||
        attachment.subnetId ||
        "Not reported",
      addressScope: {
        ...addressScopes,
        network: networkScopes.get(attachment.networkId.toLowerCase()),
        families: attachment.families,
      },
      disconnect:
        routerOwned &&
        subnet &&
        neutronResourceOwnedByProject(subnet, projectId)
          ? { subnet, projectId, regionId, routerId }
          : undefined,
    };
  });
  const columns = useMemo(
    () =>
      interfaceColumns.filter(
        ({ id }) => id !== "scope" || addressScopes.supported,
      ),
    [addressScopes.supported],
  );

  return (
    <section
      aria-labelledby="router-subnet-interfaces-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <Cable className="size-4 text-muted-foreground" />
        <h3
          id="router-subnet-interfaces-heading"
          className="text-sm font-semibold"
        >
          Subnet interfaces
        </h3>
      </div>
      <RelatedResourcesTable
        columns={columns}
        data={rows}
        layout={interfaceLayout}
        emptyIcon={Cable}
        emptyMessage="No project subnets are connected to this router."
        resourceName="subnet interface"
      />
    </section>
  );
}
