"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ChevronUp, Network, RefreshCw } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { listProjectAddressScopeNetworks, type AddressScopeNetwork } from "@/lib/openstack/neutron-address-scope-actions";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const columns: ColumnDef<AddressScopeNetwork>[] = [
  {
    id: "name",
    header: "Network",
    accessorFn: (network) => network.name || network.id,
    cell: ({ row: { original } }) => {
      const name = original.name || original.id;
      return (
        <ResourceLink href={resourceDetailHref("network", original.id)} prefetch={false}
          className="block max-w-36 truncate sm:max-w-96" title={name}>
          {name}
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    cell: ({ row: { original } }) => <IDCell value={original.id} copyLabel="Copy network ID" />,
    meta: { fieldType: "string", visible: true },
  },
];

export function AddressScopeNetworks({ scope, scopeId }: { scope: NetworkSharingScope; scopeId: string }) {
  const field = useId();
  const [open, setOpen] = useState(false);
  const result = useQuery({
    queryKey: [scope.regionId, scope.projectId, "address-scopes", "networks", scopeId],
    queryFn: () => listProjectAddressScopeNetworks(scope, scopeId),
    enabled: open,
    retry: false,
  });
  const showTable = result.isSuccess && (!result.data.incomplete || result.data.networks.length > 0);

  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${field}-heading`} className="text-sm font-semibold">Associated networks</h2>
          <Badge variant="outline">Project-owned</Badge>
        </div>
        <Button type="button" size="sm" variant="outline"
          aria-expanded={open} aria-controls={`${field}-networks`}
          onClick={() => setOpen((current) => !current)}>
          {open ? <ChevronUp /> : <ChevronDown />} {open ? "Hide networks" : "Show networks"}
        </Button>
      </header>
      <div id={`${field}-networks`} hidden={!open} className="space-y-3">
        {open && result.isPending ? (
          <p role="status" className="rounded-md border px-3 py-2.5 text-sm text-muted-foreground">Loading associated networks...</p>
        ) : null}
        {open && result.isError ? <MutationAlert>Could not load associated networks for the current project.</MutationAlert> : null}
        {open && result.isSuccess && result.data.incomplete ? (
          <MutationAlert variant="warning">Neutron did not report all network scope or ownership information. Some networks could not be verified.</MutationAlert>
        ) : null}
        {open && !showTable && !result.isPending ? (
          <Button type="button" size="sm" variant="outline" loading={result.isFetching}
            onClick={() => void result.refetch()}>
            <RefreshCw /> Retry
          </Button>
        ) : null}
        {open && showTable ? (
          <DataTable columns={columns} data={result.data.networks} emptyIcon={Network} resourceName="network"
            isRefetching={result.isFetching} refetch={() => void result.refetch()} />
        ) : null}
      </div>
    </section>
  );
}
