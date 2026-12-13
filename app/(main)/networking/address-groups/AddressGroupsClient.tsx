"use client";

import { useMemo } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ListTree } from "lucide-react";

import { AddressGroupCreateAction } from "@/components/Network/AddressGroupCreateAction";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Badge } from "@/components/ui/badge";
import {
  addressGroupsQueryOptions,
  isOwnedAddressGroup,
  projectAddressGroupsQueryOptions,
} from "@/hooks/queries/useNetworks";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { AddressGroup } from "@/types/openstack";

const addressGroupName = (group: AddressGroup) => group.name || group.id;

const compactLayout: CompactTableLayout<AddressGroup> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "addresses", label: "Addresses" },
  getRowLabel: addressGroupName,
  fullWidthDetails: ["description"],
};

export function AddressGroupsClient({
  initiallyOpen,
  projectId,
  rbacSharingSupported,
  regionId,
  support,
}: {
  initiallyOpen: boolean;
  projectId: string;
  rbacSharingSupported: boolean;
  regionId: string;
  support: OpenStackFeatureSupport;
}) {
  const groups = useSuspenseQuery(
    addressGroupsQueryOptions(regionId, projectId, rbacSharingSupported),
  );
  const projectGroups = useSuspenseQuery(
    projectAddressGroupsQueryOptions(regionId, projectId),
  );
  const columns = useMemo<ColumnDef<AddressGroup>[]>(() => {
    const owned = (group: AddressGroup) =>
      isOwnedAddressGroup(group, projectId, projectGroups.data);
    const columns: ColumnDef<AddressGroup>[] = [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-1">
            <ResourceNameCell
              href={resourceDetailHref("address-group", row.original.id)}
              value={addressGroupName(row.original)}
            />
            {!owned(row.original) ? (
              <Badge
                variant="outline"
                className="hidden in-data-[compact-preview=true]:inline-flex"
              >
                Shared
              </Badge>
            ) : null}
          </div>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: {
          fieldType: "string",
          visible: true,
          idResourceKind: "address-group",
        },
      },
      {
        id: "addresses",
        accessorFn: (group) => group.addresses.length,
        header: "Addresses",
        meta: { fieldType: "number", visible: true },
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "access",
        accessorFn: (group) => (owned(group) ? "Owned" : "Shared"),
        header: "Access",
        meta: { fieldType: "string", visible: true },
      },
    ];

    if (groups.data.some((group) => group.created_at)) {
      columns.push({
        accessorKey: "created_at",
        header: "Age",
        meta: { fieldType: "date", dateDisplay: "age", visible: false },
      });
    }

    return columns;
  }, [groups.data, projectGroups.data, projectId]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Reusable IPv4 and IPv6 address sets for security group rules.
        </p>
        <AddressGroupCreateAction
          initiallyOpen={initiallyOpen}
          projectId={projectId}
          regionId={regionId}
          support={support}
        />
      </div>
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={groups.data}
        emptyIcon={ListTree}
        getRowId={(group) => group.id}
        isRefetching={groups.isRefetching || projectGroups.isRefetching}
        refetch={() => {
          void Promise.all([groups.refetch(), projectGroups.refetch()]);
        }}
        resourceName="address group"
      />
    </>
  );
}
