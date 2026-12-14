"use client";

import { useMemo, type ComponentProps } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Cable } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Badge } from "@/components/ui/badge";
import { detectIpVersion } from "@/lib/network-address";
import type { NetworkAddressScopeReference } from "@/lib/openstack/neutron-address-scope-actions";
import {
  canRemoveRouterExternalGateway,
  routerExternalGatewayKey,
} from "@/lib/openstack/neutron-router-gateways";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { Network, RouterExternalGatewayInfo } from "@/types/openstack";
import { AttachedNetworkAddressScopes } from "./AttachedNetworkAddressScopes";
import { NetworkAddressText } from "./NetworkAddressText";
import { RemoveRouterExternalGatewayAction } from "./RouterDetailActions";

type AddressScopeProps = ComponentProps<typeof AttachedNetworkAddressScopes>;
type RemoveProps = ComponentProps<typeof RemoveRouterExternalGatewayAction>;
type GatewayRow = {
  id: string;
  gateway: RouterExternalGatewayInfo;
  label: string;
  networkHref?: string;
  position: number;
  addressScope: AddressScopeProps;
  remove?: RemoveProps;
  blocked?: string;
};

const gatewayLayout: CompactTableLayout<GatewayRow> = {
  breakpoint: "wide",
  primary: { id: "network", label: "Network", includeInDetails: true },
  secondary: {
    id: "addresses",
    label: "Fixed addresses",
    widthClassName: "w-[44%]",
  },
  getRowLabel: ({ label, position, gateway }) => {
    const role = position === 0 ? "primary" : `additional ${position}`;
    const address = gateway.external_fixed_ips[0]?.ip_address;
    return `${label} (${role}${address ? `, ${address}` : ""})`;
  },
  fullWidthDetails: ["networkId", "scope", "actions"],
};

// Scope lookups update the cells without remounting an open removal dialog.
const gatewayColumns: ColumnDef<GatewayRow>[] = [
  {
    id: "network",
    header: "Network",
    cell: ({ row }) => {
      const { networkHref, label, position } = row.original;
      return (
        <div className="space-y-1">
          {networkHref ? (
            <ResourceNameCell href={networkHref} value={label} />
          ) : (
            <code className="block text-xs text-muted-foreground in-data-[compact-preview=true]:line-clamp-3">
              {label}
            </code>
          )}
          <Badge variant={position === 0 ? "secondary" : "outline"}>
            {position === 0 ? "Primary" : "Additional"}
          </Badge>
        </div>
      );
    },
  },
  {
    id: "addresses",
    header: "Fixed addresses",
    cell: ({ row }) => {
      const { external_fixed_ips: ips } = row.original.gateway;
      return ips.length ? (
        <ul className="space-y-1">
          {ips.map(({ subnet_id, ip_address }) => (
            <li key={`${subnet_id}:${ip_address}`}>
              <NetworkAddressText value={ip_address} />
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-xs text-muted-foreground">None reported</span>
      );
    },
  },
  {
    id: "networkId",
    header: "Network ID",
    cell: ({ row }) => (
      <IDCell
        value={row.original.gateway.network_id}
        wrap
        copyLabel="Copy network ID"
      />
    ),
  },
  {
    id: "snat",
    header: "SNAT",
    cell: ({ row }) => {
      const { position, gateway } = row.original;
      const label =
        position > 0
          ? "Primary only"
          : gateway.enable_snat
            ? "Enabled"
            : "Disabled";
      return <span className="whitespace-nowrap">{label}</span>;
    },
  },
  {
    id: "scope",
    header: "Address scopes",
    cell: ({ row }) =>
      row.original.addressScope.families.length ? (
        <AttachedNetworkAddressScopes {...row.original.addressScope} />
      ) : (
        <span className="text-xs text-muted-foreground">Not reported</span>
      ),
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) =>
      row.original.remove ? (
        <RemoveRouterExternalGatewayAction {...row.original.remove} />
      ) : (
        <span className="block max-w-48 text-xs text-muted-foreground in-data-[layout=compact]:max-w-none">
          {row.original.blocked ?? "Read-only"}
        </span>
      ),
  },
];

export function RouterExternalGateways({
  gateways,
  externalNetworks,
  addressScopes,
  networkScopes,
  removeScope,
}: {
  gateways: RouterExternalGatewayInfo[];
  externalNetworks: ReadonlyMap<string, Network>;
  addressScopes: Omit<AddressScopeProps, "network" | "families">;
  networkScopes: ReadonlyMap<string, NetworkAddressScopeReference>;
  removeScope?: Omit<RemoveProps, "gateway" | "networkLabel" | "gatewayLabel">;
}) {
  const rows: GatewayRow[] = gateways.map((gateway, position) => {
    const network = externalNetworks.get(gateway.network_id);
    const label = network?.name?.trim() || gateway.network_id;
    const families = [
      ...new Set(
        gateway.external_fixed_ips
          .map(({ ip_address }) => detectIpVersion(ip_address))
          .filter((version) => version !== 0),
      ),
    ].sort();
    const removable =
      !!removeScope && canRemoveRouterExternalGateway(gateway, gateways);
    const row: GatewayRow = {
      id: routerExternalGatewayKey(gateway, position),
      gateway,
      label,
      networkHref: network
        ? resourceDetailHref("network", network.id)
        : undefined,
      position,
      addressScope: {
        ...addressScopes,
        network: networkScopes.get(gateway.network_id.toLowerCase()),
        families,
      },
      blocked:
        removeScope && !removable
          ? "Neutron cannot identify this gateway for removal because multiple gateways use this network and this one has no fixed address."
          : undefined,
    };
    if (removeScope && removable) {
      row.remove = {
        ...removeScope,
        gateway,
        networkLabel: label,
        gatewayLabel: gatewayLayout.getRowLabel(row),
      };
    }
    return row;
  });
  const columns = useMemo(
    () =>
      gatewayColumns.filter(
        ({ id }) => id !== "scope" || addressScopes.supported,
      ),
    [addressScopes.supported],
  );

  return (
    <section
      aria-labelledby="router-external-gateways-heading"
      className="space-y-3"
    >
      <div className="flex items-center gap-2">
        <Cable className="size-4 text-muted-foreground" />
        <h3
          id="router-external-gateways-heading"
          className="text-sm font-semibold"
        >
          External gateways
        </h3>
        <Badge variant="outline">{gateways.length}</Badge>
      </div>
      <RelatedResourcesTable
        columns={columns}
        data={rows}
        layout={gatewayLayout}
        emptyIcon={Cable}
        emptyMessage="No external gateways are configured on this router."
        resourceName="external gateway"
      />
    </section>
  );
}
