"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Network, RefreshCw } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { DataTable } from "@/components/DataTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import {
  COMPACT_NETWORK_LAYOUT,
  NetworkTableStatus,
  networkTableName,
} from "@/components/Network/NetworkTableCells";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { normalizeMutationProjectId } from "@/lib/mutations";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import {
  listSharedNeutronNetworks,
  type SharedNetwork,
} from "@/lib/openstack/neutron-shared-network-actions";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function SharedNetworksTable({ scope }: { scope: NetworkSharingScope }) {
  const { projects } = useCloudContext();
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "shared-networks"],
    queryFn: () => listSharedNeutronNetworks(scope),
    retry: false,
    staleTime: 0,
  });
  const columns = useMemo<ColumnDef<SharedNetwork>[]>(() => {
    const projectNames = new Map(
      projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]),
    );
    const ownerLabel = (id: string) =>
      projectNames.get(normalizeMutationProjectId(id)) || id;

    return [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <div className="min-w-0">
            <ResourceNameCell
              href={resourceDetailHref("network", row.original.id)}
              value={networkTableName(row.original)}
            />
            <span className="mt-0.5 hidden truncate text-xs text-muted-foreground in-data-[compact-preview=true]:block">
              {ownerLabel(row.original.ownerProjectId)}
            </span>
          </div>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "ownerProject",
        accessorFn: (network) => ownerLabel(network.ownerProjectId),
        header: "Owner project",
        cell: ({ row }) => (
          <span
            className="block max-w-36 truncate sm:max-w-48 in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
            title={row.original.ownerProjectId}
          >
            {ownerLabel(row.original.ownerProjectId)}
          </span>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "subnetCount",
        header: "Subnets",
        cell: ({ row }) => row.original.subnetCount ?? "-",
        meta: { fieldType: "number", visible: true },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <NetworkTableStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: { fieldType: "string", visible: true, idResourceKind: "network" },
      },
    ];
  }, [projects]);

  if (query.isPending) {
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner /> Loading shared networks.
      </p>
    );
  }
  if (query.isError) {
    return (
      <div className="space-y-3">
        <MutationAlert>Could not load shared networks.</MutationAlert>
        <Button
          type="button"
          variant="outline"
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  return (
    <DataTable
      compactLayout={COMPACT_NETWORK_LAYOUT}
      columns={columns}
      data={query.data}
      emptyIcon={Network}
      resourceName="shared network"
      isRefetching={query.isRefetching}
      refetch={() => void query.refetch()}
    />
  );
}
