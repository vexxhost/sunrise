"use client";

import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { FileText, Globe, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  useCallback,
  useMemo,
  useState,
  useTransition,
} from "react";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { DesignateRecordsetActions } from "@/components/Dns/DesignateRecordsetActions";
import {
  DesignateZoneDeleteDialog,
  DesignateZoneEditorDialog,
} from "@/components/Dns/DesignateZoneActions";
import { DetailSection } from "@/components/Instance/DetailFields";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import {
  listDesignateRecordsetsAction,
  listDesignateZoneNameserversAction,
  listDesignateZonesAction,
} from "@/lib/openstack/designate-actions";
import type {
  DesignateProjectRecordset,
  DesignateRecordset,
  DesignateZone,
} from "@/lib/openstack/designate-server";
import { ownsEditableRecordset } from "@/lib/openstack/designate-recordset-input";
import { canChangePrimaryZone } from "@/lib/openstack/designate-zone-input";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

type Scope = { regionId: string; projectId: string };
type ZoneAction = "update" | "delete";

function pollPendingRows({
  state,
}: {
  state: { error: unknown; data?: readonly { status: string }[] };
}) {
  return !state.error && state.data?.some(({ status }) => status === "PENDING")
    ? 3_000
    : false;
}

function DnsLoadState({
  pending,
  message,
  retry,
}: {
  pending: boolean;
  message: string;
  retry: () => void;
}) {
  return pending ? (
    <div
      role="status"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner /> Loading...
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <MutationAlert>{message}</MutationAlert>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        <RefreshCw className="size-4" /> Retry
      </Button>
    </div>
  );
}

const zoneColumns: ColumnDef<DesignateZone>[] = [
  {
    accessorKey: "name",
    header: "Name",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("dns-zone", row.original.id)}
        value={row.original.name}
      />
    ),
  },
  {
    accessorKey: "type",
    header: "Type",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => <DesignateStatus status={row.original.status} />,
  },
  {
    accessorKey: "action",
    header: "Action",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) =>
      row.original.action === "NONE" ? "-" : row.original.action,
  },
  {
    accessorKey: "ttl",
    header: "TTL (seconds)",
    meta: { fieldType: "number", visible: true },
    cell: ({ row }) => row.original.ttl ?? "-",
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

function zoneRecordsetsHref(zoneId: string, recordsetId?: string) {
  const query = recordsetId
    ? `?${new URLSearchParams({ recordset: recordsetId })}`
    : "";
  return `${resourceDetailHref("dns-zone", zoneId)}${query}#zone-recordsets`;
}

function buildRecordsetColumns<T extends DesignateRecordset>(
  zoneColumn?: ColumnDef<T>,
): ColumnDef<T>[] {
  return [
    {
      accessorKey: "name",
      header: "Name",
      meta: { fieldType: "string", visible: true },
      cell: ({ row: { original } }) =>
        zoneColumn ? (
          <ResourceNameCell
            href={zoneRecordsetsHref(original.zone_id, original.id)}
            value={original.name}
          />
        ) : (
          <span className="block min-w-32 max-w-64 break-words [overflow-wrap:anywhere]">
            {original.name}
          </span>
        ),
    },
    ...(zoneColumn ? [zoneColumn] : []),
    {
      accessorKey: "type",
      header: "Type",
      meta: { fieldType: "string", visible: true },
    },
    {
      id: "records",
      accessorFn: (row) => row.records.join("\n"),
      header: "Values",
      enableSorting: false,
      meta: { fieldType: "string", visible: true },
      cell: ({ row }) =>
        row.original.records.length ? (
          <div className="flex items-start gap-1">
            <ul className="min-w-36 max-w-md space-y-1 whitespace-pre-wrap break-words font-mono [overflow-wrap:anywhere]">
              {row.original.records.map((record, index) => (
                <li key={index}>{record}</li>
              ))}
            </ul>
            <CopyButton
              className="-my-1 shrink-0 text-muted-foreground"
              label={`Copy ${row.original.type} records for ${row.original.name}`}
              value={row.original.records.join("\n")}
            />
          </div>
        ) : (
          "-"
        ),
    },
    {
      accessorKey: "ttl",
      header: "TTL (seconds)",
      meta: { fieldType: "number", visible: true },
      cell: ({ row }) => row.original.ttl ?? "Zone default",
    },
    {
      accessorKey: "status",
      header: "Status",
      meta: { fieldType: "string", visible: true },
      cell: ({ row }) => <DesignateStatus status={row.original.status} />,
    },
    {
      accessorKey: "description",
      header: "Description",
      meta: { fieldType: "string", visible: false },
      cell: ({ row }) => row.original.description || "-",
    },
    {
      accessorKey: "action",
      header: "Action",
      meta: { fieldType: "string", visible: false },
      cell: ({ row }) =>
        row.original.action === "NONE" ? "-" : row.original.action,
    },
  ];
}

const recordsetColumns = buildRecordsetColumns<DesignateRecordset>();
const projectRecordsetColumns =
  buildRecordsetColumns<DesignateProjectRecordset>({
    accessorKey: "zoneName",
    header: "Zone",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => (
      <ResourceNameCell
        href={zoneRecordsetsHref(row.original.zone_id)}
        value={row.original.zoneName}
      />
    ),
  });
const recordsetActionColumns = ["action"];

export function DesignateProjectRecordsetsTable({
  recordsets,
  pagination,
  showAction,
}: {
  recordsets: DesignateProjectRecordset[];
  pagination: ReactNode;
  showAction?: boolean;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  return (
    <DataTable
      columns={projectRecordsetColumns}
      data={recordsets}
      emptyIcon={FileText}
      getRowId={({ id }) => id}
      resourceName="project recordset"
      forceVisibleColumnIds={showAction ? recordsetActionColumns : undefined}
      serverPageNavigation={pagination}
      isRefetching={refreshing}
      refetch={() => startRefresh(() => router.refresh())}
    />
  );
}

export function DesignateZonesTable({ regionId, projectId }: Scope) {
  const query = useQuery({
    queryKey: [regionId, projectId, "designate", "zones"],
    queryFn: () => listDesignateZonesAction(regionId, projectId),
    retry: false,
    refetchInterval: pollPendingRows,
  });
  const [target, setTarget] = useState<{
    action: ZoneAction;
    zoneId: string;
  } | null>(null);
  const openAction = useCallback((action: ZoneAction, zone: DesignateZone) => {
    if (canChangePrimaryZone(zone, action))
      setTarget({ action, zoneId: zone.id });
  }, []);
  const columns = useMemo<ColumnDef<DesignateZone>[]>(
    () => [
      ...zoneColumns,
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        enableSorting: false,
        cell: ({ row: { original: zone } }) => (
          <div className="flex items-center gap-1">
            <EditActionButton
              compact
              label={`Edit ${zone.name}`}
              disabled={!canChangePrimaryZone(zone, "update")}
              onClick={() => openAction("update", zone)}
            />
            <Button
              aria-label={`Delete ${zone.name}`}
              title={`Delete ${zone.name}`}
              size="icon-sm"
              variant="ghost"
              tone="danger"
              disabled={!canChangePrimaryZone(zone, "delete")}
              onClick={() => openAction("delete", zone)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ),
      },
    ],
    [openAction],
  );
  const rowActions = useMemo<DataTableRowAction<DesignateZone>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        isDisabled: (rows) =>
          rows.length !== 1 || !canChangePrimaryZone(rows[0], "update"),
        onClick: (rows) => {
          if (rows.length === 1) openAction("update", rows[0]);
        },
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive",
        isDisabled: (rows) =>
          rows.length !== 1 || !canChangePrimaryZone(rows[0], "delete"),
        onClick: (rows) => {
          if (rows.length === 1) openAction("delete", rows[0]);
        },
      },
    ],
    [openAction],
  );
  if (!query.data || query.isError)
    return (
      <DnsLoadState
        pending={query.isPending}
        message="Could not load DNS zones in this project."
        retry={() => void query.refetch()}
      />
    );
  const zone = query.data.find(({ id }) => id === target?.zoneId);
  const scope = { regionId, projectId };
  return (
    <>
      <DataTable
        columns={columns}
        data={query.data}
        resourceName="DNS zone"
        emptyIcon={Globe}
        getRowId={({ id }) => id}
        isRefetching={query.isRefetching}
        refetch={() => void query.refetch()}
        rowActions={rowActions}
      />
      {zone && target?.action === "update" && (
        <DesignateZoneEditorDialog
          key={zone.id}
          scope={scope}
          zone={zone}
          open
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
        />
      )}
      {zone && target?.action === "delete" && (
        <DesignateZoneDeleteDialog
          key={zone.id}
          scope={scope}
          zone={zone}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  );
}

export function DesignateRecordsetsTable({
  regionId,
  projectId,
  zone,
  focusId,
}: Scope & {
  zone: Pick<DesignateZone, "id" | "name" | "type" | "status" | "action">;
  focusId?: string;
}) {
  const { id: zoneId, name: zoneName } = zone;
  const query = useQuery({
    queryKey: [regionId, projectId, "designate", "zones", zoneId, "recordsets"],
    queryFn: () => listDesignateRecordsetsAction(regionId, projectId, zoneId),
    retry: false,
    refetchInterval: pollPendingRows,
  });
  const primary = zone.type === "PRIMARY";
  const zoneReady = canChangePrimaryZone(zone, "update");
  const refetch = query.refetch;
  const rows = focusId
    ? query.data?.filter(({ id }) => id === focusId)
    : query.data;
  const columns = useMemo<ColumnDef<DesignateRecordset>[]>(
    () =>
      primary
        ? [
            ...recordsetColumns,
            {
              id: "actions",
              header: "Actions",
              enableHiding: false,
              enableSorting: false,
              cell: ({ row }) =>
                ownsEditableRecordset(row.original, projectId) ? (
                  <DesignateRecordsetActions
                    regionId={regionId}
                    projectId={projectId}
                    zoneId={zoneId}
                    zoneName={zoneName}
                    zoneReady={zoneReady}
                    recordset={row.original}
                    onChanged={() => void refetch()}
                  />
                ) : (
                  <span className="text-muted-foreground">
                    {row.original.managed === true ? "Managed" : "Read-only"}
                  </span>
                ),
            },
          ]
        : recordsetColumns,
    [primary, projectId, refetch, regionId, zoneId, zoneName, zoneReady],
  );
  return (
    <section className="space-y-3" aria-labelledby="zone-recordsets">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="zone-recordsets" className="scroll-mt-28 text-sm font-semibold">
          Recordsets
        </h2>
        {focusId ? (
          <ResourceLink href={zoneRecordsetsHref(zoneId)}>
            View all recordsets
          </ResourceLink>
        ) : (
          primary &&
          query.data &&
          !query.isError && (
            <DesignateRecordsetActions
              regionId={regionId}
              projectId={projectId}
              zoneId={zoneId}
              zoneName={zoneName}
              zoneReady={zoneReady}
              onChanged={() => void refetch()}
            />
          )
        )}
      </div>
      {!rows || query.isError ? (
        <DnsLoadState
          pending={query.isPending}
          message="Could not load recordsets in this zone."
          retry={() => void refetch()}
        />
      ) : focusId && rows.length === 0 ? (
        <MutationAlert variant="warning">
          This recordset is no longer available in this zone.
        </MutationAlert>
      ) : (
        <DataTable
          key={focusId ?? "all"}
          columns={columns}
          data={rows}
          resourceName="recordset"
          emptyIcon={FileText}
          getRowId={({ id }) => id}
          isRefetching={query.isRefetching}
          refetch={() => void refetch()}
        />
      )}
    </section>
  );
}

export function DesignateZoneNameservers({
  regionId,
  projectId,
  zoneId,
}: Scope & { zoneId: string }) {
  const query = useQuery({
    queryKey: [
      regionId,
      projectId,
      "designate",
      "zones",
      zoneId,
      "nameservers",
    ],
    queryFn: () =>
      listDesignateZoneNameserversAction(regionId, projectId, zoneId),
    retry: false,
  });
  const nameservers = query.data;
  return (
    <DetailSection
      title="Authoritative nameservers"
      actions={
        nameservers?.length && !query.isError ? (
          <CopyButton
            label="Copy all nameservers"
            value={nameservers.map(({ hostname }) => hostname).join("\n")}
          />
        ) : undefined
      }
    >
      {!nameservers || query.isError ? (
        <div className="p-3">
          <DnsLoadState
            pending={query.isPending}
            message="Could not load nameservers for this zone."
            retry={() => void query.refetch()}
          />
        </div>
      ) : nameservers.length ? (
        <ul className="divide-y">
          {nameservers.map(({ hostname, priority }) => (
            <li
              key={hostname}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm"
            >
              <code className="min-w-0 [overflow-wrap:anywhere]">
                {hostname}
              </code>
              <span className="text-muted-foreground">Priority {priority}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          No nameservers reported.
        </p>
      )}
    </DetailSection>
  );
}
