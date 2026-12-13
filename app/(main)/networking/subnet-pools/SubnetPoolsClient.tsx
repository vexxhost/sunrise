"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { GitBranch } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { IpamVersionCell } from "@/components/Network/IpamVersionCell";
import { SubnetPoolCreateAction } from "@/components/Network/SubnetPoolCreateAction";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Badge } from "@/components/ui/badge";
import { subnetPoolsQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import type { SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const poolName = (pool: SubnetPoolChoice) => pool.name || "Unnamed subnet pool";

const compactLayout: CompactTableLayout<SubnetPoolChoice> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "family", label: "IP version" },
  getRowLabel: poolName,
  fullWidthDetails: ["prefixes", "address_scope_id"],
};

export function SubnetPoolsClient({ scope, canCreate, addressScopesSupported }: {
  scope: NetworkSharingScope;
  canCreate: boolean;
  addressScopesSupported: boolean;
}) {
  const { projects } = useCloudContext();
  const query = useQuery(subnetPoolsQueryOptions(scope));
  const columns = useMemo<ColumnDef<SubnetPoolChoice>[]>(() => {
    const names = new Map(projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]));
    const visible = { fieldType: "string", visible: true } as const;
    return [
      { accessorKey: "name", header: "Name", meta: visible, cell: ({ row }) => (
        <div className="flex max-w-60 flex-wrap items-center gap-2">
          <ResourceNameCell
            href={resourceDetailHref("subnet-pool", row.original.id)}
            value={poolName(row.original)}
          />
          {row.original.is_default ? <Badge variant="outline">Default pool</Badge> : null}
        </div>
      ) },
      { accessorKey: "id", header: "ID", meta: { ...visible, idResourceKind: "subnet-pool" } },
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
      { id: "prefixes", header: "Pool prefixes", accessorFn: (row) => row.prefixes?.join(", ") || "None", meta: visible,
        cell: ({ getValue }) => (
          <span
            className="block max-w-64 truncate font-mono text-xs in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
            title={String(getValue())}
          >
            {String(getValue())}
          </span>
        ),
      },
      { id: "prefixLengths", header: "Allocatable lengths", accessorFn: (row) => (
        `/${row.min_prefixlen} to /${row.max_prefixlen} (default /${row.default_prefixlen})`
      ), meta: visible },
      { id: "owner", header: "Owner", accessorFn: (row) => {
        const owner = row.project_id ?? row.tenant_id;
        return names.get(normalizeMutationProjectId(owner)) ?? owner ?? "Not reported";
      }, meta: visible },
      { id: "access", header: "Access", accessorFn: (row) => neutronResourceOwnedByProject(row, scope.projectId) ? "Owned" : "Shared", meta: visible },
      { accessorKey: "address_scope_id", header: "Address scope", meta: { ...visible, visible: false },
        cell: ({ row }) => row.original.address_scope_id ? <IDCell value={row.original.address_scope_id} copyLabel="Copy address scope ID" wrap /> : "None" },
    ];
  }, [projects, scope.projectId]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Subnet Pools</h1>
        {canCreate ? <SubnetPoolCreateAction scope={scope} addressScopesSupported={addressScopesSupported} /> : null}
      </header>
      {query.isError ? <MutationAlert>Could not load subnet pools from Neutron.</MutationAlert> : null}
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={query.data ?? []}
        emptyIcon={GitBranch}
        getRowId={(pool) => pool.id}
        isRefetching={query.isFetching}
        refetch={() => void query.refetch()}
        resourceName="subnet pool"
      />
    </div>
  );
}
