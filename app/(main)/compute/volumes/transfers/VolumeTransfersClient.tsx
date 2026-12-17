"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowRightLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Button } from "@/components/ui/button";
import { listCinderTransferPage } from "@/lib/openstack/cinder-transfer-read-actions";

type Transfer = Extract<
  Awaited<ReturnType<typeof listCinderTransferPage>>,
  { ok: true }
>["data"]["transfers"][number];

function transferName(transfer: Transfer) {
  return transfer.name?.trim() || "Unnamed transfer";
}

const columns: ColumnDef<Transfer>[] = [
  {
    id: "name",
    accessorFn: transferName,
    header: "Name",
    cell: ({ getValue }) => <ResourceNameCell value={getValue<string>()} />,
    meta: { fieldType: "string" },
  },
  { accessorKey: "id", header: "ID", meta: { fieldType: "string" } },
  {
    accessorKey: "volume_id",
    header: "Volume ID",
    meta: { idResourceKind: "volume", fieldType: "string" },
  },
  {
    id: "snapshots",
    accessorFn: ({ no_snapshots }) =>
      no_snapshots === null
        ? "Not reported"
        : no_snapshots
          ? "Excluded"
          : "Included",
    header: "Snapshots",
    meta: { fieldType: "string" },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age" },
  },
];

const compactLayout: CompactTableLayout<Transfer> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "created_at", label: "Age", widthClassName: "w-24" },
  getRowLabel: transferName,
};

export function VolumeTransfersClient({
  regionId,
  projectId,
}: {
  regionId?: string;
  projectId?: string;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const scoped = Boolean(regionId && projectId);
  const query = useQuery({
    queryKey: [regionId, projectId, "volume-transfers", cursor],
    queryFn: () => listCinderTransferPage({ regionId, projectId }, cursor),
    enabled: scoped,
    retry: false,
  });
  const page = !query.isError && query.data?.ok ? query.data.data : null;
  const error = !scoped
    ? "Select a project and region to view transfers."
    : query.isError
      ? "Could not load volume transfers. Try again shortly."
      : query.data && !query.data.ok
        ? query.data.error.message
        : null;
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));
  const canNext = Boolean(next && !cyclic && !query.isFetching);
  const pageNumber = history.length + 1;

  return (
    <section aria-label="Pending volume transfers" className="space-y-3">
      <DataTable
        compactLayout={compactLayout}
        columns={columns}
        data={page?.transfers ?? []}
        getRowId={({ id }) => id}
        resourceName="volume transfer"
        emptyIcon={ArrowRightLeft}
        emptyMessage={
          error
            ? "Volume transfers unavailable"
            : query.isPending
              ? "Loading volume transfers"
              : page?.transfers.length === 0
                ? "No pending volume transfers"
                : undefined
        }
        emptyDetails={
          error
            ? { role: "alert", description: error }
            : query.isPending
              ? { role: "status" }
              : undefined
        }
        processServerPageLocally
        isRefetching={query.isFetching}
        refetch={scoped ? () => void query.refetch() : undefined}
        serverPageNavigation={
          next || history.length > 0 ? (
            <nav
              aria-label="Volume transfer pages"
              className="flex items-center gap-1"
            >
              <Button
                type="button"
                variant="ghost"
                aria-label="Previous transfer page"
                aria-disabled={pageNumber === 1}
                className="aria-disabled:opacity-50"
                onClick={() =>
                  setHistory((previous) =>
                    previous.length ? previous.slice(0, -1) : previous,
                  )
                }
              >
                <ChevronLeft aria-hidden />
                <span className="hidden sm:inline">Previous</span>
              </Button>
              <span
                className="min-w-8 whitespace-nowrap text-center text-sm tabular-nums"
                aria-live="polite"
              >
                <span className="sr-only">Page </span>
                {pageNumber}
              </span>
              <Button
                type="button"
                variant="ghost"
                aria-label="Next transfer page"
                aria-disabled={!canNext}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (canNext && next)
                    setHistory((previous) =>
                      previous.includes(next) ? previous : [...previous, next],
                    );
                }}
              >
                <ChevronRight aria-hidden />
                <span className="hidden sm:inline">Next</span>
              </Button>
            </nav>
          ) : null
        }
      />
      {cyclic ? (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not continue this transfer list. Refresh and try again.
        </p>
      ) : null}
    </section>
  );
}
