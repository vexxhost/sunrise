"use client";

import { useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowRightLeft, X } from "lucide-react";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { listCinderTransferPage } from "@/lib/openstack/cinder-transfer-read-actions";
import { cancelCinderTransfer } from "@/lib/openstack/cinder-transfer-actions";
import { classifyMutationSubmission } from "@/lib/openstack/mutation-submission";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  refreshCinderTransferQueries,
  volumeTransfersKey,
} from "@/hooks/queries/useCinderTransfers";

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
  const [target, setTarget] = useState<Transfer | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submittedIds, setSubmittedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const listRef = useRef<HTMLElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const queryClient = useQueryClient();
  const cursor = history.at(-1) ?? null;
  const scoped = Boolean(regionId && projectId);
  const query = useQuery({
    queryKey: [...volumeTransfersKey({ regionId, projectId }), cursor],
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

  function closeCancel() {
    setTarget(null);
    setCancelError(null);
  }

  function confirmCancel() {
    if (
      inFlight.current ||
      !target ||
      !projectId ||
      !regionId ||
      submittedIds.has(target.id)
    )
      return;
    if (
      !page?.transfers.some(
        ({ id, volume_id }) =>
          id === target.id && volume_id === target.volume_id,
      )
    ) {
      setCancelError(
        "This transfer is no longer on the current page. Refresh Transfers and try again.",
      );
      return;
    }
    const scope = { projectId, regionId };
    inFlight.current = true;
    setCancelError(null);
    startTransition(async () => {
      try {
        const [response] = await Promise.allSettled([
          cancelCinderTransfer(scope, {
            id: target.id,
            volumeId: target.volume_id,
          }),
        ]);
        const submission = classifyMutationSubmission(response, scope);
        if (submission.state === "rejected") {
          setCancelError(submission.message);
          return;
        }
        setSubmittedIds((current) => new Set([...current, target.id]));
        setNotice(
          submission.state === "accepted"
            ? submission.result.message
            : "Could not confirm cancellation. Refresh Transfers and check the volume before taking another action.",
        );
        closeCancel();
        await refreshCinderTransferQueries(
          queryClient,
          scope,
          target.volume_id,
        );
      } finally {
        inFlight.current = false;
      }
    });
  }

  const cancelActions: DataTableRowAction<Transfer>[] = [
    {
      label: "Cancel transfer",
      icon: X,
      requiresSingleSelection: true,
      getDisabledReason: ([transfer]) =>
        submittedIds.has(transfer.id)
          ? "Cancellation was already requested. Refresh to check the transfer."
          : undefined,
      onClick: ([transfer], trigger) => {
        if (!transfer || submittedIds.has(transfer.id)) return;
        triggerRef.current = trigger;
        setTarget(transfer);
      },
    },
  ];

  return (
    <section
      ref={listRef}
      tabIndex={-1}
      aria-label="Pending volume transfers"
      className="space-y-3"
    >
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <DataTable
        compactLayout={compactLayout}
        columns={columns}
        data={page?.transfers ?? []}
        getRowId={({ id }) => id}
        resourceName="volume transfer"
        rowActions={cancelActions}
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
            <CursorPageNavigation
              label="Volume transfer pages"
              resource="transfer"
              pageNumber={pageNumber}
              canNext={canNext}
              onPrevious={() => setHistory((previous) => previous.slice(0, -1))}
              onNext={() => {
                if (next)
                  setHistory((previous) =>
                    previous.includes(next) ? previous : [...previous, next],
                  );
              }}
            />
          ) : null
        }
      />
      {cyclic ? (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not continue this transfer list. Refresh and try again.
        </p>
      ) : null}
      <MutationConfirmationDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) closeCancel();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        title="Cancel volume transfer?"
        description="This invalidates the transfer key. It does not delete the volume or its snapshots."
        confirmLabel="Cancel transfer"
        cancelLabel="Keep transfer"
        pendingLabel="Canceling"
        pending={pending}
        error={cancelError}
        onConfirm={confirmCancel}
      >
        {target ? (
          <p className="text-sm wrap-anywhere">{transferName(target)}</p>
        ) : null}
      </MutationConfirmationDialog>
    </section>
  );
}
