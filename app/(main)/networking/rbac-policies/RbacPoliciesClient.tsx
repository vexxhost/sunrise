"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, ShieldCheck } from "lucide-react";

import { DataTable } from "@/components/DataTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { NeutronRbacPolicyActions } from "@/components/Network/NeutronRbacPolicyActions";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { neutronRbacInventoryQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  manageableNeutronRbacAccess,
  type NeutronRbacPolicy,
} from "@/lib/openstack/neutron-rbac-inventory";
import {
  resourceDetailHref,
  type ResourceDetailKind,
} from "@/lib/resource-detail-paths";

const typeLabels = new Map([
  ["network", "Network"],
  ["qos_policy", "QoS policy"],
  ["security_group", "Security group"],
  ["address_scope", "Address scope"],
  ["subnetpool", "Subnet pool"],
  ["address_group", "Address group"],
]);

const linkKinds = new Map<string, ResourceDetailKind>([
  ["network", "network"],
  ["security_group", "security-group"],
  ["address_group", "address-group"],
]);

const actionLabels = new Map([
  ["access_as_shared", "Shared access"],
  ["access_as_external", "External gateway access"],
]);

export function RbacPoliciesClient({
  addressGroupSharingSupported,
  securityGroupSharingSupported,
  regionId,
  projectId,
}: {
  addressGroupSharingSupported: boolean;
  securityGroupSharingSupported: boolean;
  regionId: string;
  projectId: string;
}) {
  const {
    projects,
    user: { roles },
  } = useCloudContext();
  const query = useQuery(neutronRbacInventoryQueryOptions(regionId, projectId));
  const columns = useMemo<ColumnDef<NeutronRbacPolicy>[]>(() => {
    const names = new Map(
      projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]),
    );
    const projectName = (id: string | null) =>
      id === "*"
        ? "All projects"
        : id
          ? names.get(normalizeMutationProjectId(id)) || id
          : "Unknown";
    function renderProject(id: string | null, kind: "owner" | "target") {
      const label = projectName(id);
      return id && label === id ? (
        <IDCell value={id} copyLabel={`Copy ${kind} project ID`} />
      ) : (
        <span className="block max-w-40 truncate" title={label}>
          {label}
        </span>
      );
    }
    const text = { fieldType: "string", visible: true } as const;
    return [
      {
        id: "resource",
        header: "Resource",
        accessorFn: (row) => row.resource?.name ?? row.objectId,
        cell: ({ row: { original: row } }) => {
          const kind = linkKinds.get(row.objectType);
          const href =
            kind && row.resource
              ? resourceDetailHref(kind, row.objectId)
              : undefined;
          return row.resource?.name ? (
            <div className="flex min-w-0 max-w-44 flex-col items-start gap-0.5 sm:max-w-64">
              {href ? (
                <ResourceLink
                  className="block max-w-full truncate"
                  href={href}
                  prefetch={false}
                  title={row.resource.name}
                >
                  {row.resource.name}
                </ResourceLink>
              ) : (
                <span className="max-w-full truncate" title={row.resource.name}>
                  {row.resource.name}
                </span>
              )}
              <IDCell value={row.objectId} copyLabel="Copy resource ID" />
            </div>
          ) : (
            <IDCell
              value={row.objectId}
              href={href}
              copyLabel="Copy resource ID"
            />
          );
        },
        meta: text,
      },
      {
        id: "action",
        header: "Action",
        accessorFn: (row) => actionLabels.get(row.action) ?? row.action,
        cell: ({ getValue }) => (
          <span className="block min-w-24 max-w-44 whitespace-normal [overflow-wrap:anywhere]">
            {String(getValue())}
          </span>
        ),
        meta: text,
      },
      {
        id: "resourceType",
        header: "Type",
        accessorFn: (row) => typeLabels.get(row.objectType) ?? row.objectType,
        meta: text,
      },
      {
        id: "owner",
        header: "Owning project",
        accessorFn: (row) => projectName(row.ownerProjectId),
        cell: ({ row }) => renderProject(row.original.ownerProjectId, "owner"),
        meta: text,
      },
      {
        id: "target",
        header: "Target project",
        accessorFn: (row) => projectName(row.targetProjectId),
        cell: ({ row }) =>
          renderProject(row.original.targetProjectId, "target"),
        meta: text,
      },
      { accessorKey: "direction", header: "Direction", meta: text },
      { accessorKey: "id", header: "ID", meta: text },
      {
        id: "manage",
        header: "Actions",
        enableSorting: false,
        enableHiding: false,
        cell: ({ row: { original: policy } }) => {
          const access = manageableNeutronRbacAccess(
            policy,
            projectId,
            roles,
            addressGroupSharingSupported,
            securityGroupSharingSupported,
          );
          return access ? (
            <NeutronRbacPolicyActions
              access={access}
              policy={policy}
              scope={{ projectId, regionId }}
            />
          ) : (
            <span className="text-xs text-muted-foreground">Read-only</span>
          );
        },
      },
    ];
  }, [addressGroupSharingSupported, securityGroupSharingSupported, projectId, projects, regionId, roles]);

  if (query.isPending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading RBAC policies...
      </p>
    );

  const result = query.data;
  if (query.isError || !result?.ok) {
    return (
      <div className="flex flex-wrap items-start gap-3">
        <MutationAlert>
          {result && !result.ok
            ? result.message
            : "Unable to load RBAC policies."}
        </MutationAlert>
        {(!result || result.ok || result.retryable) && (
          <Button
            type="button"
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className="size-4" />
            Retry
          </Button>
        )}
      </div>
    );
  }

  return (
    <DataTable
      columns={columns}
      data={result.policies}
      getRowId={({ id }) => id}
      emptyIcon={ShieldCheck}
      isRefetching={query.isRefetching}
      refetch={() => void query.refetch()}
      resourceName="RBAC policy"
    />
  );
}
