"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ChevronUp, GitBranch, RefreshCw } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { listProjectSubnetPoolAllocations, type SubnetPoolAllocation } from "@/lib/openstack/neutron-subnet-pool-actions";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const columns: ColumnDef<SubnetPoolAllocation>[] = [
  {
    id: "subnet",
    header: "Subnet",
    accessorFn: (row) => row.name || row.id,
    cell: ({ row: { original } }) => {
      const name = original.name || original.id;
      return (
        <ResourceLink
          href={`${resourceDetailHref("network", original.networkId)}?${new URLSearchParams({ subnet: original.id })}`}
          className="block max-w-36 truncate sm:max-w-96"
          title={name}
          prefetch={false}
          scroll={false}
        >
          {name}
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "cidr",
    header: "CIDR",
    cell: ({ row: { original } }) => <code className="whitespace-normal [overflow-wrap:anywhere]">{original.cidr}</code>,
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "network",
    header: "Network",
    accessorFn: (row) => row.networkName || row.networkId,
    cell: ({ row: { original } }) => {
      const name = original.networkName || original.networkId;
      return (
        <ResourceLink
          href={resourceDetailHref("network", original.networkId)}
          className="block max-w-36 truncate sm:max-w-96"
          title={name}
          prefetch={false}
        >
          {name}
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
];

export function SubnetPoolAllocations({ scope, poolId }: { scope: NetworkSharingScope; poolId: string }) {
  const field = useId();
  const [open, setOpen] = useState(false);
  const allocations = useQuery({
    queryKey: [scope.regionId, scope.projectId, "subnetpools", "allocations", poolId],
    queryFn: () => listProjectSubnetPoolAllocations(scope, poolId),
    enabled: open,
    retry: false,
  });

  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${field}-heading`} className="text-sm font-semibold">Subnet allocations</h2>
          <Badge variant="outline">Current project</Badge>
        </div>
        <Button
          type="button" size="sm" variant="outline"
          aria-expanded={open} aria-controls={`${field}-allocations`}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? <ChevronUp /> : <ChevronDown />} {open ? "Hide allocations" : "Show allocations"}
        </Button>
      </header>
      <div id={`${field}-allocations`} hidden={!open}>
        {open && allocations.isPending ? (
          <p role="status" className="rounded-md border px-3 py-2.5 text-sm text-muted-foreground">Loading subnet allocations...</p>
        ) : null}
        {open && allocations.isError ? (
          <div className="flex flex-wrap items-start gap-2">
            <MutationAlert>Could not load subnet allocations for the current project.</MutationAlert>
            <Button type="button" size="sm" variant="outline"
              loading={allocations.isFetching} onClick={() => void allocations.refetch()}>
              <RefreshCw /> Retry
            </Button>
          </div>
        ) : null}
        {open && allocations.isSuccess ? (
          <DataTable
            columns={columns} data={allocations.data} emptyIcon={GitBranch} resourceName="subnet allocation"
            isRefetching={allocations.isFetching} refetch={() => void allocations.refetch()}
          />
        ) : null}
      </div>
    </section>
  );
}
