"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Waypoints } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { AddressScopeActions } from "@/components/Network/AddressScopeActions";
import { IpamVersionCell } from "@/components/Network/IpamVersionCell";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { addressScopeChoicesQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const scopeName = (scope: AddressScopeChoice) =>
  scope.name || "Unnamed address scope";

const compactLayout: CompactTableLayout<AddressScopeChoice> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "family", label: "IP version" },
  getRowLabel: scopeName,
};

export function AddressScopesClient({ scope, canCreate }: { scope: NetworkSharingScope; canCreate: boolean }) {
  const { projects } = useCloudContext();
  const query = useQuery(addressScopeChoicesQueryOptions(scope));
  const columns = useMemo<ColumnDef<AddressScopeChoice>[]>(() => {
    const names = new Map(projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]));
    const visible = { fieldType: "string", visible: true } as const;
    return [
      { accessorKey: "name", header: "Name", meta: visible, cell: ({ row }) => (
        <ResourceNameCell
          href={resourceDetailHref("address-scope", row.original.id)}
          value={scopeName(row.original)}
        />
      ) },
      { accessorKey: "id", header: "ID", meta: { ...visible, idResourceKind: "address-scope" } },
      {
        id: "family",
        header: "IP version",
        accessorFn: (row) => `IPv${row.ip_version}`,
        meta: visible,
        cell: ({ row, getValue }) => (
          <IpamVersionCell
            version={String(getValue())}
            shared={!neutronResourceOwnedByProject(row.original, scope.projectId)}
          />
        ),
      },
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
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={query.data ?? []}
        emptyIcon={Waypoints}
        getRowId={(resource) => resource.id}
        isRefetching={query.isFetching}
        refetch={() => void query.refetch()}
        resourceName="address scope"
      />
    </div>
  );
}
