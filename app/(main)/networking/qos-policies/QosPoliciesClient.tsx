"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Gauge } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { QosPolicyCreateAction } from "@/components/Network/QosPolicyActions";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { qosPoliciesQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import type { QosPolicyChoice } from "@/lib/openstack/neutron-policy-resource-choices";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const policyName = (policy: QosPolicyChoice) => policy.name || policy.id;

const compactLayout: CompactTableLayout<QosPolicyChoice> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "access", label: "Access", widthClassName: "w-24" },
  getRowLabel: policyName,
};

export function QosPoliciesClient({
  canCreate,
  scope,
}: {
  canCreate: boolean;
  scope: NetworkSharingScope;
}) {
  const { projects } = useCloudContext();
  const { projectId, regionId } = scope;
  const query = useQuery(qosPoliciesQueryOptions(regionId, projectId));
  const columns = useMemo<ColumnDef<QosPolicyChoice>[]>(() => {
    const names = new Map(projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]));
    return [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("qos-policy", row.original.id)}
            value={policyName(row.original)}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: { fieldType: "string", visible: true, idResourceKind: "qos-policy" },
      },
      {
        id: "owner",
        header: "Owner",
        accessorFn: (row) => {
          const owner = row.project_id ?? row.tenant_id;
          return names.get(normalizeMutationProjectId(owner)) ?? owner ?? "Not reported";
        },
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "access",
        header: "Access",
        accessorFn: (row) => neutronResourceOwnedByProject(row, projectId) ? "Owned" : "Shared",
        meta: { fieldType: "string", visible: true },
      },
    ];
  }, [projects, projectId]);

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">QoS Policies</h1>
        {canCreate ? <QosPolicyCreateAction scope={scope} /> : null}
      </header>
      {query.isError ? <MutationAlert>Could not load QoS policies from Neutron.</MutationAlert> : null}
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={query.data ?? []}
        emptyIcon={Gauge}
        getRowId={(policy) => policy.id}
        isRefetching={query.isFetching}
        refetch={() => void query.refetch()}
        resourceName="QoS policy"
      />
    </>
  );
}
