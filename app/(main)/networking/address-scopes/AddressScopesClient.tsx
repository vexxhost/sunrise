"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Waypoints } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { AddressScopeActions } from "@/components/Network/AddressScopeActions";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { addressScopeChoicesQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function AddressScopesClient({ scope, canCreate }: { scope: NetworkSharingScope; canCreate: boolean }) {
  const { projects } = useCloudContext();
  const query = useQuery(addressScopeChoicesQueryOptions(scope));
  const columns = useMemo<ColumnDef<AddressScopeChoice>[]>(() => {
    const names = new Map(projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]));
    const visible = { fieldType: "string", visible: true } as const;
    return [
      { accessorKey: "name", header: "Name", meta: visible, cell: ({ row }) => (
        <ResourceLink href={resourceDetailHref("address-scope", row.original.id)} prefetch={false} className="block max-w-60 [overflow-wrap:anywhere]">
          {row.original.name || "Unnamed address scope"}
        </ResourceLink>
      ) },
      { accessorKey: "id", header: "ID", meta: { ...visible, idResourceKind: "address-scope" } },
      { id: "family", header: "IP version", accessorFn: (row) => `IPv${row.ip_version}`, meta: visible },
      { id: "owner", header: "Owner", accessorFn: (row) => {
        const owner = row.project_id ?? row.tenant_id;
        return names.get(normalizeMutationProjectId(owner)) ?? owner ?? "Not reported";
      }, meta: visible },
      { id: "access", header: "Access", accessorFn: (row) => neutronResourceOwnedByProject(row, scope.projectId) ? "Owned" : "Shared", meta: visible },
    ];
  }, [projects, scope.projectId]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Address Scopes</h1>
        {canCreate ? <AddressScopeActions scope={scope} /> : null}
      </header>
      {query.isError ? <MutationAlert>Could not load address scopes from Neutron.</MutationAlert> : null}
      <DataTable columns={columns} data={query.data ?? []} emptyIcon={Waypoints} isRefetching={query.isFetching}
        refetch={() => void query.refetch()} resourceName="address scope" />
    </div>
  );
}
