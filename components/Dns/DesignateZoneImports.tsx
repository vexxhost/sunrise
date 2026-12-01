"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, Upload } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { DesignateZoneImportAction } from "@/components/Dns/DesignateZoneImportAction";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { globalSearchIndexKey } from "@/lib/global-search";
import { listDesignateZoneImportsAction } from "@/lib/openstack/designate-actions";
import type { DesignateZoneImport } from "@/lib/openstack/designate-import-server";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const columns: ColumnDef<DesignateZoneImport>[] = [
  {
    accessorKey: "id",
    header: "Import ID",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => (
      <IDCell value={row.original.id} copyLabel="Copy import ID" />
    ),
  },
  {
    accessorKey: "status",
    header: "Status",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => <DesignateStatus status={row.original.status} />,
  },
  {
    accessorKey: "message",
    header: "Message",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) => (
      <span className="block min-w-32 max-w-lg whitespace-normal [overflow-wrap:anywhere]">
        {row.original.message || "-"}
      </span>
    ),
  },
  {
    accessorKey: "zone_id",
    header: "Zone ID",
    meta: { fieldType: "string", visible: true },
    cell: ({ row }) =>
      row.original.status === "COMPLETE" && row.original.zone_id ? (
        <IDCell
          value={row.original.zone_id}
          href={resourceDetailHref("dns-zone", row.original.zone_id)}
          copyLabel="Copy imported zone ID"
        />
      ) : (
        "-"
      ),
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function DesignateZoneImports({ scope }: { scope: DesignateScope }) {
  const client = useQueryClient();
  const prefix = [scope.regionId, scope.projectId, "designate"];
  const key = [...prefix, "zone-imports"];
  const query = useQuery({
    queryKey: key,
    queryFn: () => listDesignateZoneImportsAction(scope),
    refetchInterval: ({ state }) =>
      !state.error && state.data?.some(({ status }) => status === "PENDING")
        ? 3_000
        : false,
    retry: false,
  });

  function onSubmitted(task?: DesignateZoneImport) {
    if (task)
      client.setQueryData<DesignateZoneImport[]>(key, (previous) => [
        task,
        ...(previous ?? []).filter(({ id }) => id !== task.id),
      ]);
    void client.invalidateQueries({ queryKey: key, exact: true });
    void client.invalidateQueries({
      queryKey: [...prefix, "zones"],
      exact: true,
    });
    void client.invalidateQueries({
      queryKey: globalSearchIndexKey(scope.regionId, scope.projectId),
      exact: true,
    });
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Zone Imports</h1>
        {query.data && (
          <DesignateZoneImportAction scope={scope} onSubmitted={onSubmitted} />
        )}
      </header>
      {query.isError && (
        <div className="flex flex-wrap items-center gap-2">
          <MutationAlert>Could not refresh zone imports.</MutationAlert>
          <Button
            type="button"
            variant="outline"
            loading={query.isRefetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw /> Retry
          </Button>
        </div>
      )}
      {query.isPending && (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner /> Loading...
        </p>
      )}
      {query.data && (
        <DataTable
          columns={columns}
          data={query.data}
          resourceName="zone import"
          emptyIcon={Upload}
          getRowId={({ id }) => id}
          isRefetching={query.isRefetching}
          refetch={() => void query.refetch()}
        />
      )}
    </div>
  );
}
