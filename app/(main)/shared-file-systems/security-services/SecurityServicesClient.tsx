"use client";

import { useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Pencil, ShieldCheck, Trash2 } from "lucide-react";

import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  SecurityServiceMutationDialog,
  type SecurityServiceMutationKind,
} from "@/components/SharedFileSystem/SecurityServiceMutationDialog";
import { Badge } from "@/components/ui/badge";
import { securityServicesQueryOptions } from "@/hooks/queries/useManila";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  resourceDetailHref,
  SECURITY_SERVICE_LIST_ID,
} from "@/lib/resource-detail-paths";
import type { ManilaSecurityService } from "@/types/openstack";

function typeLabel(type: ManilaSecurityService["type"]) {
  return type === "active_directory"
    ? "Active Directory"
    : type === "kerberos"
      ? "Kerberos"
      : "LDAP";
}

const serviceName = (service: ManilaSecurityService) =>
  service.name || "Unnamed security service";

const compactLayout: CompactTableLayout<ManilaSecurityService> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: serviceName,
  fullWidthDetails: ["server"],
};

const columns: ColumnDef<ManilaSecurityService>[] = [
  {
    accessorKey: "name",
    header: "Name",
    enableHiding: false,
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("security-service", row.original.id)}
        value={serviceName(row.original)}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    enableHiding: false,
    meta: {
      fieldType: "string",
      visible: true,
      monospace: true,
      idResourceKind: "security-service",
    },
  },
  {
    accessorKey: "type",
    header: "Type",
    cell: ({ row }) => typeLabel(row.original.type),
    meta: {
      fieldType: "string",
      visible: true,
      filterValue: (service) => [typeLabel(service.type), service.type],
    },
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => (
      <Badge
        variant={row.original.status === "active" ? "secondary" : "outline"}
        className="max-w-full whitespace-normal text-left wrap-anywhere"
      >
        {row.original.status || "Unknown"}
      </Badge>
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "share-networks",
    accessorFn: (service) => service.share_networks?.length ?? 0,
    header: "Share Networks",
    meta: { fieldType: "number", visible: true },
  },
  {
    accessorKey: "server",
    header: "Server",
    cell: ({ row }) => row.original.server || "-",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function SecurityServicesClient({
  projectId,
  regionId,
}: {
  projectId?: string;
  regionId?: string;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(SECURITY_SERVICE_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const query = useMemo(
    () => securityServicesQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(query);
  const [target, setTarget] = useState<ManilaSecurityService | null>(null);
  const [action, setAction] = useState<SecurityServiceMutationKind | null>(
    null,
  );
  const scope = useMemo(
    () => (projectId ? { projectId, regionId } : null),
    [projectId, regionId],
  );
  const rowActions = useMemo<DataTableRowAction<ManilaSecurityService>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setTarget(rows[0] ?? null);
          setAction("edit");
        },
        isDisabled: (rows: ManilaSecurityService[]) => rows.length !== 1,
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => {
          triggerRef.current = trigger;
          setTarget(rows[0] ?? null);
          setAction("delete");
        },
        isDisabled: (rows: ManilaSecurityService[]) => rows.length !== 1,
      },
    ],
    [triggerRef],
  );
  const closeDialog = () => {
    setTarget(null);
    setAction(null);
  };

  return (
    <section
      ref={listRef}
      id={SECURITY_SERVICE_LIST_ID}
      tabIndex={-1}
      aria-label="Security services list"
      className="scroll-mt-24"
    >
      <DataTable
        columns={columns}
        compactLayout={compactLayout}
        data={data}
        emptyIcon={ShieldCheck}
        getRowId={(service) => service.id}
        isRefetching={isRefetching}
        refetch={refetch}
        resourceName="security service"
        rowActions={rowActions}
      />
      {target && action && scope ? (
        <SecurityServiceMutationDialog
          key={`${target.id}:${action}`}
          action={action}
          onCloseAutoFocus={onCloseAutoFocus}
          service={target}
          scope={scope}
          onOpenChange={closeDialog}
          onComplete={async (deleted) => {
            if (deleted) triggerRef.current = null;
            await queryClient.invalidateQueries({ queryKey: query.queryKey });
          }}
        />
      ) : null}
    </section>
  );
}
