"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, Trash2, Upload } from "lucide-react";
import { useMemo, useRef, useState, useTransition } from "react";
import { DataTable } from "@/components/DataTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { DesignateZoneImportAction } from "@/components/Dns/DesignateZoneImportAction";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { globalSearchIndexKey } from "@/lib/global-search";
import {
  listDesignateZoneImportsAction,
  removeDesignateZoneImportAction,
} from "@/lib/openstack/designate-actions";
import { canRemoveZoneImport } from "@/lib/openstack/designate-import-input";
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
  const heading = useRef<HTMLHeadingElement>(null);
  const getFocusFallback = () => heading.current;
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const [removalTarget, setRemovalTarget] = useState<DesignateZoneImport>();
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
  const importColumns = useMemo<ColumnDef<DesignateZoneImport>[]>(
    () => [
      ...columns,
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        size: 56,
        enableHiding: false,
        enableSorting: false,
        cell: ({ row }) =>
          canRemoveZoneImport(row.original.status) ? (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                tone="danger"
                size="icon-sm"
                aria-label={`Remove import entry ${row.original.id}`}
                aria-haspopup="dialog"
                title="Remove from import history"
                onClick={(event) => {
                  triggerRef.current = event.currentTarget;
                  setRemovalTarget(row.original);
                }}
              >
                <Trash2 />
              </Button>
            </div>
          ) : null,
      },
    ],
    [triggerRef],
  );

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

  async function onRemoved(id: string) {
    await client.cancelQueries({ queryKey: key, exact: true });
    triggerRef.current = null;
    client.setQueryData<DesignateZoneImport[]>(key, (previous) =>
      previous?.filter((task) => task.id !== id),
    );
    setRemovalTarget(undefined);
    void client.invalidateQueries({ queryKey: key, exact: true });
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold">
          Zone Imports
        </h1>
        {query.data && (
          <DesignateZoneImportAction
            scope={scope}
            onSubmitted={onSubmitted}
            getFocusFallback={getFocusFallback}
          />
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
          columns={importColumns}
          data={query.data}
          resourceName="zone import"
          emptyIcon={Upload}
          getRowId={({ id }) => id}
          isRefetching={query.isRefetching}
          refetch={() => void query.refetch()}
        />
      )}
      {removalTarget && (
        <RemoveZoneImportDialog
          key={removalTarget.id}
          scope={scope}
          task={removalTarget}
          onClose={() => setRemovalTarget(undefined)}
          onCloseAutoFocus={onCloseAutoFocus}
          onRemoved={onRemoved}
          onRefresh={() => void query.refetch()}
        />
      )}
    </div>
  );
}

function RemoveZoneImportDialog({
  scope,
  task,
  onClose,
  onCloseAutoFocus,
  onRemoved,
  onRefresh,
}: {
  scope: DesignateScope;
  task: DesignateZoneImport;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onRemoved: (id: string) => Promise<void>;
  onRefresh: () => void;
}) {
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await removeDesignateZoneImportAction(scope, task.id);
        if (result.ok) {
          await onRemoved(task.id);
        } else {
          setError(result.error.message);
          onRefresh();
        }
      } catch {
        setError(
          "Could not confirm removal. Check the import history before retrying.",
        );
        onRefresh();
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
      title="Remove import history entry?"
      description="This removes the history entry only. The imported zone and its records are not deleted."
      confirmLabel="Remove entry"
      pendingLabel="Removing entry"
      pending={pending}
      error={error}
      variant="destructive"
      onConfirm={confirm}
    >
      <div className="space-y-1 rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]">
        {task.message && <p>{task.message}</p>}
        <code className="text-xs text-muted-foreground">{task.id}</code>
      </div>
    </MutationConfirmationDialog>
  );
}
