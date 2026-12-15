"use client";

import type { ComponentProps } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Route } from "lucide-react";

import { OperatorAdvisory } from "@/components/cloud/OperatorAdvisory";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Badge } from "@/components/ui/badge";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import type { HostRoute } from "@/types/openstack";
import { NetworkAddressText } from "./NetworkAddressText";
import {
  AddRouterRouteAction,
  RouterRouteRowActions,
} from "./RouterRouteActions";

type RouteScope = Omit<ComponentProps<typeof AddRouterRouteAction>, "routes">;
type StaticRouteRow = HostRoute & {
  id: string;
  actions?: ComponentProps<typeof RouterRouteRowActions>;
};

const routeLayout: CompactTableLayout<StaticRouteRow> = {
  primary: { id: "destination", label: "Destination" },
  secondary: { id: "nexthop", label: "Next hop", widthClassName: "w-[44%]" },
  getRowLabel: ({ destination, nexthop }) => `${destination} via ${nexthop}`,
  fullWidthDetails: ["actions"],
};

const routeColumns: ColumnDef<StaticRouteRow>[] = [
  {
    accessorKey: "destination",
    header: "Destination",
    cell: ({ row }) => <NetworkAddressText value={row.original.destination} />,
  },
  {
    accessorKey: "nexthop",
    header: "Next hop",
    cell: ({ row }) => <NetworkAddressText value={row.original.nexthop} />,
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) =>
      row.original.actions ? (
        <RouterRouteRowActions {...row.original.actions} />
      ) : (
        <span className="text-xs text-muted-foreground">Read-only</span>
      ),
  },
];

export function RouterStaticRoutes({
  routes,
  owned,
  support,
  ...scope
}: RouteScope & {
  routes: HostRoute[];
  owned: boolean;
  support: OpenStackFeatureSupport;
}) {
  const canManage = owned && support.status !== "unsupported";
  const rows: StaticRouteRow[] = routes.map((route) => ({
    ...route,
    id: JSON.stringify([route.destination, route.nexthop]),
    actions: canManage ? { ...scope, route, routes } : undefined,
  }));
  return (
    <section
      aria-labelledby="router-static-routes-heading"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Route className="size-4 text-muted-foreground" />
          <h3
            id="router-static-routes-heading"
            className="text-sm font-semibold"
          >
            Static routes
          </h3>
          <Badge variant="outline">{routes.length}</Badge>
        </div>
        {canManage && <AddRouterRouteAction {...scope} routes={routes} />}
      </div>
      {support.status === "unsupported" && (
        <OperatorAdvisory
          id="networking.static-route-changes-unsupported"
          regionId={scope.regionId}
        >
          <MutationAlert variant="info" title="Static route changes unavailable">
            {support.message}
          </MutationAlert>
        </OperatorAdvisory>
      )}
      <RelatedResourcesTable
        columns={routeColumns}
        data={rows}
        layout={routeLayout}
        emptyIcon={Route}
        emptyMessage="No static routes are configured on this router."
        resourceName="static route"
      />
    </section>
  );
}
