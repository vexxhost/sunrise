"use client";

import { useRef } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, Shield } from "lucide-react";

import { IDCell } from "@/components/DataTable/IDCell";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import type { PortSecurityGroupChoice } from "@/lib/openstack/neutron-policy-resource-choices";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

type CatalogStatus = "loading" | "ready" | "failed" | "unsupported";
type GroupRow = {
  id: string;
  group?: PortSecurityGroupChoice;
  shared: boolean;
  unresolvedLabel: string;
};

const groupColumns: ColumnDef<GroupRow>[] = [
  {
    id: "group",
    header: "Security group",
    cell: ({ row }) => {
      const { group, shared, unresolvedLabel } = row.original;
      if (!group) {
        return (
          <span className="text-xs text-muted-foreground">
            {unresolvedLabel}
          </span>
        );
      }

      return (
        <div className="space-y-1">
          <ResourceLink
            href={resourceDetailHref("security-group", group.id)}
            prefetch={false}
            className="block wrap-anywhere"
          >
            {group.name.trim() || "Unnamed security group"}
          </ResourceLink>
          {shared && <Badge variant="outline">Shared</Badge>}
        </div>
      );
    },
  },
  {
    accessorKey: "id",
    header: "Group ID",
    cell: ({ row }) => (
      <IDCell value={row.original.id} copyLabel="Copy security group ID" wrap />
    ),
  },
];

const unresolvedLabels: Record<CatalogStatus, string> = {
  loading: "Looking up group...",
  ready: "Not in current catalog",
  failed: "Name unavailable",
  unsupported: "Lookup unavailable",
};

export function PortSecurityGroupsSection({
  groupIds,
  catalog,
  status,
  projectId,
  onRetry,
  retrying = false,
}: {
  groupIds?: string[] | null;
  catalog?: PortSecurityGroupChoice[];
  status: CatalogStatus;
  projectId: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  if (status === "unsupported" && !groupIds?.length) return null;

  const choices = new Map<string, PortSecurityGroupChoice>(
    status === "unsupported"
      ? []
      : catalog?.map((group) => [group.id.toLowerCase(), group]),
  );
  const rows: GroupRow[] = [...new Set(groupIds ?? [])].map((id) => {
    const group = choices.get(id.toLowerCase());
    const owner = group?.project_id ?? group?.tenant_id;
    return {
      id,
      group,
      shared: Boolean(
        group &&
        owner &&
        neutronResourceOwnedByProject(group, owner) &&
        !neutronResourceOwnedByProject(group, projectId),
      ),
      unresolvedLabel: unresolvedLabels[status],
    };
  });
  return (
    <section
      aria-labelledby="port-security-groups-heading"
      className="min-w-0 space-y-3"
    >
      <h3
        ref={heading}
        id="port-security-groups-heading"
        tabIndex={-1}
        className="text-sm font-semibold"
      >
        Security groups
      </h3>
      {status === "failed" && rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-xs text-muted-foreground">
            Could not load security group names.
          </p>
          {onRetry && (
            <Button
              variant="outline"
              size="sm"
              loading={retrying}
              onClick={() => {
                heading.current?.focus({ preventScroll: true });
                onRetry();
              }}
            >
              <RefreshCw className="size-4" />
              Retry
            </Button>
          )}
        </div>
      )}
      <RelatedResourcesTable
        columns={groupColumns}
        data={rows}
        emptyIcon={Shield}
        emptyMessage={
          groupIds == null
            ? "Security group attachments were not reported."
            : "No security groups applied."
        }
        resourceName="attached security group"
      />
    </section>
  );
}
