"use client";

import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  FileText,
  Globe,
  Pencil,
  RefreshCw,
  Share2,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ComponentProps,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { DesignateRecordsetActions } from "@/components/Dns/DesignateRecordsetActions";
import { DesignateRecordsetReadOnly } from "@/components/Dns/DesignateRecordsetReadOnly";
import {
  DesignateZoneDeleteDialog,
  DesignateZoneEditorDialog,
} from "@/components/Dns/DesignateZoneActions";
import { DetailSection } from "@/components/Instance/DetailFields";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  listDesignateRecordsetsAction,
  listDesignateZoneNameserversAction,
  listDesignateZonesAction,
  listIncomingDesignateRecordsetsAction,
  listIncomingDesignateZonesAction,
  mutateIncomingDesignateRecordsetAction,
} from "@/lib/openstack/designate-actions";
import type {
  DesignateProjectRecordset,
  DesignateRecordset,
  DesignateZone,
  IncomingDesignateZone,
} from "@/lib/openstack/designate-server";
import {
  ownsEditableRecordset,
  type RecordsetMutation,
} from "@/lib/openstack/designate-recordset-input";
import {
  canChangePrimaryZone,
  canDeleteZone,
} from "@/lib/openstack/designate-zone-input";
import {
  DNS_ZONE_LIST_ID,
  resourceDetailHref,
  sharedDnsZoneHref,
  zoneRecordsetsHref,
} from "@/lib/resource-detail-paths";

type Scope = { regionId: string; projectId: string };
type ZoneAction = "update" | "delete";
const ZoneDialogOpen = createContext(false);

function ZoneRowEditAction(props: ComponentProps<typeof EditActionButton>) {
  const dialogOpen = useContext(ZoneDialogOpen);
  return <EditActionButton {...props} showTooltip={!dialogOpen} />;
}

const COMPACT_RECORDSET_LAYOUT: CompactTableLayout<DesignateRecordset> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "type", label: "Type", widthClassName: "w-20" },
  getRowLabel: (recordset) => `${recordset.type} ${recordset.name}`,
  fullWidthDetails: ["records"],
};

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
  retrying,
  message,
  retry,
}: {
  pending: boolean;
  retrying?: boolean;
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={retrying}
        onClick={retry}
      >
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

function buildRecordsetColumns<T extends DesignateRecordset>(
  zoneColumn?: ColumnDef<T>,
  zoneAccess: "owned" | "shared" = "owned",
): ColumnDef<T>[] {
  const nameClass =
    "block min-w-32 max-w-64 whitespace-normal wrap-anywhere in-data-[layout=compact]:min-w-0 in-data-[layout=compact]:max-w-full in-data-[compact-preview=true]:line-clamp-3";
  return [
    {
      accessorKey: "name",
      header: "Name",
      meta: { fieldType: "string", visible: true },
      cell: ({ row: { original } }) =>
        zoneColumn ? (
          <ResourceLink
            href={zoneRecordsetsHref(original.zone_id, original.id, zoneAccess)}
            prefetch={false}
            className={nameClass}
            aria-label={`${original.name} ${original.type} recordset`}
          >
            {original.name}
          </ResourceLink>
        ) : (
          <span className={nameClass}>{original.name}</span>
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
            <ul className="min-w-36 max-w-md space-y-1 font-mono whitespace-pre-wrap wrap-anywhere in-data-[layout=compact]:min-w-0 in-data-[layout=compact]:max-w-none in-data-[layout=compact]:flex-1">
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
function buildProjectRecordsetColumns(zoneAccess: "owned" | "shared") {
  return buildRecordsetColumns<DesignateProjectRecordset>(
    {
      accessorKey: "zoneName",
      header: "Zone",
      meta: { fieldType: "string", visible: true },
      cell: ({ row }) => (
        <ResourceNameCell
          href={zoneRecordsetsHref(row.original.zone_id, undefined, zoneAccess)}
          value={row.original.zoneName}
        />
      ),
    },
    zoneAccess,
  );
}
const projectRecordsetColumns = buildProjectRecordsetColumns("owned");
const sharedProjectRecordsetColumns = buildProjectRecordsetColumns("shared");
const recordsetActionColumns = ["action"];

export function DesignateProjectRecordsetsTable({
  recordsets,
  pagination,
  showAction,
  zoneAccess = "owned",
}: {
  recordsets: DesignateProjectRecordset[];
  pagination: ReactNode;
  showAction?: boolean;
  zoneAccess?: "owned" | "shared";
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  return (
    <DataTable
      compactLayout={COMPACT_RECORDSET_LAYOUT}
      columns={
        zoneAccess === "shared"
          ? sharedProjectRecordsetColumns
          : projectRecordsetColumns
      }
      data={recordsets}
      emptyIcon={FileText}
      getRowId={({ id }) => id}
      resourceName={
        zoneAccess === "shared" ? "shared zone recordset" : "project recordset"
      }
      forceVisibleColumnIds={showAction ? recordsetActionColumns : undefined}
      serverPageNavigation={pagination}
      isRefetching={refreshing}
      refetch={() => startRefresh(() => router.refresh())}
    />
  );
}

export function DesignateZonesTable({ regionId, projectId }: Scope) {
  const zoneList = useRef<HTMLElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => zoneList.current,
  );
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
  useEffect(() => {
    if (window.location.hash === `#${DNS_ZONE_LIST_ID}`)
      zoneList.current?.focus({ preventScroll: true });
  }, []);
  const openAction = useCallback(
    (
      action: ZoneAction,
      zone: DesignateZone,
      trigger: HTMLButtonElement | null,
    ) => {
      if (
        action === "delete"
          ? canDeleteZone(zone)
          : canChangePrimaryZone(zone, "update")
      ) {
        triggerRef.current = trigger;
        setTarget({ action, zoneId: zone.id });
      }
    },
    [triggerRef],
  );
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
            <ZoneRowEditAction
              compact
              label={`Edit ${zone.name}`}
              aria-haspopup="dialog"
              disabled={!canChangePrimaryZone(zone, "update")}
              onClick={(event) =>
                openAction("update", zone, event.currentTarget)
              }
            />
            <Button
              aria-label={`Delete ${zone.name}`}
              aria-haspopup="dialog"
              title={`Delete ${zone.name}`}
              size="icon-sm"
              variant="ghost"
              tone="danger"
              disabled={!canDeleteZone(zone)}
              onClick={(event) =>
                openAction("delete", zone, event.currentTarget)
              }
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
        onClick: (rows, trigger) => {
          if (rows.length === 1) openAction("update", rows[0], trigger);
        },
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive",
        isDisabled: (rows) => rows.length !== 1 || !canDeleteZone(rows[0]),
        onClick: (rows, trigger) => {
          if (rows.length === 1) openAction("delete", rows[0], trigger);
        },
      },
    ],
    [openAction],
  );
  const zone =
    query.isSuccess && query.data.find(({ id }) => id === target?.zoneId);
  const scope = { regionId, projectId };
  return (
    <section
      ref={zoneList}
      id={DNS_ZONE_LIST_ID}
      tabIndex={-1}
      aria-label="DNS zones list"
      className="scroll-mt-24"
    >
      {query.isSuccess ? (
        <ZoneDialogOpen value={target !== null}>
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
        </ZoneDialogOpen>
      ) : (
        <DnsLoadState
          pending={query.isPending}
          message="Could not load DNS zones in this project."
          retry={() => void query.refetch()}
        />
      )}
      {zone && target?.action === "update" && (
        <DesignateZoneEditorDialog
          key={zone.id}
          scope={scope}
          zone={zone}
          open
          onCloseAutoFocus={onCloseAutoFocus}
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
          onCloseAutoFocus={(event, deleted) => {
            if (deleted) triggerRef.current = null;
            onCloseAutoFocus(event);
          }}
        />
      )}
    </section>
  );
}

function SharedZoneHeader({ zone }: { zone: IncomingDesignateZone }) {
  return (
    <header className="space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <h1 className="min-w-0 text-2xl font-semibold [overflow-wrap:anywhere]">
          {zone.name}
        </h1>
        <CopyButton label="Copy zone name" value={zone.name} />
        <Badge variant="outline">Shared with this project</Badge>
        <DesignateStatus status={zone.status} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>Owner project</span>
        <code className="min-w-0 [overflow-wrap:anywhere]">
          {zone.project_id}
        </code>
        <CopyButton label="Copy owner project ID" value={zone.project_id} />
      </div>
    </header>
  );
}

export function DesignateRecordsetsTable({
  regionId,
  projectId,
  zone: initialZone,
  focusId,
  shared = false,
}: Scope & {
  zone: IncomingDesignateZone;
  focusId?: string;
  shared?: boolean;
}) {
  const { id: zoneId } = initialZone;
  const recordsetsHeading = useRef<HTMLHeadingElement>(null);
  const getFocusFallback = useCallback(() => recordsetsHeading.current, []);
  const query = useQuery({
    queryKey: [
      regionId,
      projectId,
      "designate",
      shared ? "shared-zones" : "zones",
      zoneId,
      "recordsets",
    ],
    queryFn: async (): Promise<{
      zone?: IncomingDesignateZone;
      recordsets: DesignateRecordset[];
    }> =>
      shared
        ? listIncomingDesignateRecordsetsAction({ regionId, projectId }, zoneId)
        : {
            recordsets: await listDesignateRecordsetsAction(
              regionId,
              projectId,
              zoneId,
            ),
          },
    retry: false,
    refetchInterval: ({ state }) =>
      !state.error &&
      (state.data?.zone?.status === "PENDING" ||
        state.data?.recordsets?.some(({ status }) => status === "PENDING"))
        ? 3_000
        : false,
  });
  const zone = query.data?.zone ?? initialZone;
  const zoneName = zone.name;
  const primary = zone.type === "PRIMARY";
  const zoneReady = canChangePrimaryZone(zone, "update");
  const refetch = query.refetch;
  const mutateShared = useCallback(
    (input: RecordsetMutation) =>
      mutateIncomingDesignateRecordsetAction(
        { regionId, projectId },
        zoneId,
        input,
      ),
    [regionId, projectId, zoneId],
  );
  const recordsets = query.data?.recordsets;
  const rows = focusId
    ? recordsets?.filter(({ id }) => id === focusId)
    : recordsets;
  const compactLayout = {
    ...COMPACT_RECORDSET_LAYOUT,
    defaultExpandedRowId: focusId,
  };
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
                ownsEditableRecordset(
                  row.original,
                  projectId,
                  shared ? undefined : zoneName,
                ) ? (
                  <DesignateRecordsetActions
                    regionId={regionId}
                    projectId={projectId}
                    zoneId={zoneId}
                    zoneName={zoneName}
                    zoneReady={zoneReady}
                    recordset={row.original}
                    mutate={shared ? mutateShared : undefined}
                    onChanged={refetch}
                    getFocusFallback={getFocusFallback}
                  />
                ) : (
                  <DesignateRecordsetReadOnly
                    recordset={row.original}
                    activeProjectId={projectId}
                    zoneName={zoneName}
                  />
                ),
            },
          ]
        : recordsetColumns,
    [
      getFocusFallback,
      mutateShared,
      primary,
      projectId,
      refetch,
      regionId,
      shared,
      zoneId,
      zoneName,
      zoneReady,
    ],
  );
  const table = (
    <section className="space-y-3" aria-labelledby="zone-recordsets">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          ref={recordsetsHeading}
          id="zone-recordsets"
          tabIndex={-1}
          className="scroll-mt-28 text-sm font-semibold"
        >
          Recordsets
        </h2>
        {focusId ? (
          <ResourceLink
            href={zoneRecordsetsHref(
              zoneId,
              undefined,
              shared ? "shared" : "owned",
            )}
          >
            View all recordsets
          </ResourceLink>
        ) : (
          primary &&
          recordsets &&
          !query.isError && (
            <DesignateRecordsetActions
              regionId={regionId}
              projectId={projectId}
              zoneId={zoneId}
              zoneName={zoneName}
              zoneReady={zoneReady}
              allowDelegation={!shared}
              mutate={shared ? mutateShared : undefined}
              onChanged={refetch}
              getFocusFallback={getFocusFallback}
            />
          )
        )}
      </div>
      {!rows || query.isError ? (
        <DnsLoadState
          pending={query.isPending}
          retrying={query.isFetching}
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
          compactLayout={compactLayout}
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
  if (!shared) return table;
  return (
    <>
      {query.isError ? (
        <h1 className="text-2xl font-semibold">Shared DNS Zone</h1>
      ) : (
        <SharedZoneHeader zone={zone} />
      )}
      {table}
    </>
  );
}

const incomingZoneColumns: ColumnDef<IncomingDesignateZone>[] = [
  {
    accessorKey: "name",
    header: "Name",
    meta: { fieldType: "string", visible: true },
    cell: ({ row: { original: zone } }) => (
      <ResourceNameCell href={sharedDnsZoneHref(zone.id)} value={zone.name} />
    ),
  },
  {
    accessorKey: "project_id",
    header: "Owner Project ID",
    meta: { fieldType: "string", visible: true },
    cell: ({ row: { original: zone } }) => (
      <IDCell copyLabel="Copy owner project ID" value={zone.project_id} />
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
    cell: ({ row: { original: zone } }) => (
      <DesignateStatus status={zone.status} />
    ),
  },
];

export function IncomingDesignateZonesTable({ regionId, projectId }: Scope) {
  const query = useQuery({
    queryKey: [regionId, projectId, "designate", "shared-zones"],
    queryFn: () => listIncomingDesignateZonesAction({ regionId, projectId }),
    retry: false,
    refetchInterval: pollPendingRows,
  });
  if (!query.data || query.isError) {
    return (
      <DnsLoadState
        pending={query.isPending}
        retrying={query.isFetching}
        message="Could not load zones shared with this project."
        retry={() => void query.refetch()}
      />
    );
  }
  return (
    <DataTable
      columns={incomingZoneColumns}
      data={query.data}
      resourceName="shared zone"
      emptyIcon={Share2}
      getRowId={({ id }) => id}
      isRefetching={query.isRefetching}
      refetch={() => void query.refetch()}
    />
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
