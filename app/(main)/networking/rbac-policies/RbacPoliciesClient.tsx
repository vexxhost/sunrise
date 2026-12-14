"use client";

import { useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, ShieldCheck } from "lucide-react";

import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { NeutronRbacPolicyActions } from "@/components/Network/NeutronRbacPolicyActions";
import { Button } from "@/components/ui/button";
import { neutronRbacInventoryQueryOptions } from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  manageableNeutronRbacAccess,
  neutronGrantResourceLabels,
  type NeutronGrantResource,
  type NeutronRbacPolicy,
} from "@/lib/openstack/neutron-rbac-inventory";
import {
  resourceDetailHref,
  type ResourceDetailKind,
} from "@/lib/resource-detail-paths";

const typeLabels = new Map(Object.entries(neutronGrantResourceLabels));

const linkKinds = new Map<string, ResourceDetailKind>([
  ["network", "network"],
  ["security_group", "security-group"],
  ["address_group", "address-group"],
  ["address_scope", "address-scope"],
  ["qos_policy", "qos-policy"],
  ["subnetpool", "subnet-pool"],
]);

const actionLabels = new Map([
  ["access_as_shared", "Shared access"],
  ["access_as_external", "External gateway access"],
]);

const resourceName = (policy: NeutronRbacPolicy) =>
  policy.resource?.name || policy.objectId;
const resourceType = (policy: NeutronRbacPolicy) =>
  typeLabels.get(policy.objectType) ?? policy.objectType;

export function RbacPoliciesClient({
  headingId,
  supportedResources,
  regionId,
  projectId,
}: {
  headingId: string;
  supportedResources: NeutronGrantResource[];
  regionId: string;
  projectId: string;
}) {
  const {
    projects,
    user: { roles },
  } = useCloudContext();
  const inventory = useRef<HTMLDivElement>(null);
  const query = useQuery(neutronRbacInventoryQueryOptions(regionId, projectId));
  const projectName = useMemo(() => {
    const names = new Map(
      projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]),
    );
    return (id: string | null) =>
      id === "*"
        ? "All projects"
        : id
          ? names.get(normalizeMutationProjectId(id)) || id
          : "Unknown";
  }, [projects]);
  const compactLayout: CompactTableLayout<NeutronRbacPolicy> = {
    primary: { id: "resource", label: "Resource", includeInDetails: true },
    secondary: {
      id: "target",
      label: "Target project",
      widthClassName: "w-32",
    },
    getRowLabel: (policy) =>
      `${resourceName(policy)} to ${projectName(policy.targetProjectId)}`,
    fullWidthDetails: ["owner", "id"],
  };
  const columns = useMemo<ColumnDef<NeutronRbacPolicy>[]>(() => {
    function focusInventory(event: Event, policyId?: string) {
      const actions = inventory.current?.querySelectorAll<HTMLButtonElement>(
        "[data-rbac-policy-action]",
      );
      const action =
        policyId && actions
          ? Array.from(actions).find(
              (button) =>
                button.dataset.rbacPolicyAction === policyId &&
                !button.disabled &&
                button.getClientRects().length > 0,
            )
          : undefined;
      const destination = action ?? document.getElementById(headingId);
      if (!destination) return;
      destination.focus();
      if (destination.ownerDocument.activeElement === destination)
        event.preventDefault();
    }

    function renderProject(id: string | null, kind: "owner" | "target") {
      const label = projectName(id);
      return id && label === id ? (
        <IDCell
          value={id}
          copyLabel={`Copy ${kind} project ID`}
          wrap="compact"
        />
      ) : (
        <span
          className="block max-w-40 truncate in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
          title={label}
        >
          {label}
        </span>
      );
    }
    const text = { fieldType: "string", visible: true } as const;
    return [
      {
        id: "resource",
        header: "Resource",
        accessorFn: resourceName,
        cell: ({ row: { original: row } }) => {
          const kind = linkKinds.get(row.objectType);
          const href =
            kind && row.resource
              ? resourceDetailHref(kind, row.objectId)
              : undefined;
          return (
            <div className="flex min-w-0 max-w-44 flex-col items-start gap-0.5 sm:max-w-64">
              {row.resource?.name ? (
                <>
                  {href ? (
                    <ResourceNameCell href={href} value={row.resource.name} />
                  ) : (
                    <span
                      className="block max-w-full truncate in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere in-data-[compact-preview=true]:line-clamp-3"
                      title={row.resource.name}
                    >
                      {row.resource.name}
                    </span>
                  )}
                  <div className="max-w-full in-data-[compact-preview=true]:hidden">
                    <IDCell
                      value={row.objectId}
                      copyLabel="Copy resource ID"
                      wrap="compact"
                    />
                  </div>
                </>
              ) : (
                <IDCell
                  value={row.objectId}
                  href={href}
                  copyLabel="Copy resource ID"
                  wrap="compact"
                />
              )}
              <span className="hidden text-xs text-muted-foreground in-data-[compact-preview=true]:block">
                {resourceType(row)}
              </span>
            </div>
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
        accessorFn: resourceType,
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
            supportedResources,
          );
          return access ? (
            <NeutronRbacPolicyActions
              access={access}
              onMutationFocusFallback={(event, kind, policyId) =>
                focusInventory(
                  event,
                  kind === "retarget" ? policyId : undefined,
                )
              }
              policy={policy}
              scope={{ projectId, regionId }}
            />
          ) : (
            <span className="text-xs text-muted-foreground">Read-only</span>
          );
        },
      },
    ];
  }, [headingId, supportedResources, projectId, projectName, regionId, roles]);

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
    <div ref={inventory}>
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={result.policies}
        getRowId={({ id }) => id}
        emptyIcon={ShieldCheck}
        isRefetching={query.isRefetching}
        refetch={() => void query.refetch()}
        resourceName="RBAC policy"
      />
    </div>
  );
}
