"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, ScrollText, Trash2 } from "lucide-react";

import { OrderCreateSheet } from "@/components/KeyManager/OrderCreateSheet";
import { BarbicanStatus } from "@/components/KeyManager/BarbicanStatus";
import {
  deleteOrder,
  useRecordOrderRemoval,
} from "@/components/KeyManager/useRecordOrderRemoval";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { ordersQueryOptions } from "@/hooks/queries/useBarbican";
import {
  getOrderResultIds,
  orderDisplayName,
  orderStatusDetail,
} from "@/lib/openstack/barbican-presentation";
import type { MutationScope } from "@/lib/mutations";
import {
  KEY_MANAGER_LIST_IDS,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
import type { BarbicanOrder, BarbicanPage } from "@/types/openstack";

const compactOrderLayout: CompactTableLayout<BarbicanOrder> = {
  breakpoint: "wide",
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: orderDisplayName,
  fullWidthDetails: ["id", "result", "actions"],
};

function OrderResultCell({ order }: { order: BarbicanOrder }) {
  const { secretId, containerId } = getOrderResultIds(order);
  const detail = orderStatusDetail(order);
  if (!secretId && !containerId && !detail) return "Not available";

  return (
    <div className="space-y-1">
      {secretId ? (
        <ResourceLink
          className="block w-fit"
          href={resourceDetailHref("secret", secretId)}
          prefetch={false}
          title={secretId}
        >
          Generated secret
        </ResourceLink>
      ) : null}
      {containerId ? (
        <ResourceLink
          className="block w-fit"
          href={resourceDetailHref("secret-container", containerId)}
          prefetch={false}
          title={containerId}
        >
          Generated container
        </ResourceLink>
      ) : null}
      {detail ? (
        <span
          className="block max-w-[min(14rem,13cqw)] truncate in-data-[layout=compact]:max-w-none in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
          title={detail}
        >
          {detail}
        </span>
      ) : null}
    </div>
  );
}

export function OrdersClient({
  initiallyCreateOpen,
  initialData,
  projectId,
  regionId,
}: {
  initiallyCreateOpen: boolean;
  initialData: BarbicanPage<BarbicanOrder>;
  projectId: string;
  regionId: string;
}) {
  const clearCreateIntent = useClearCreateActionIntent();
  const recordRemoval = useRecordOrderRemoval();
  const query = useQuery({
    ...ordersQueryOptions(regionId, projectId),
    initialData,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.items.some(({ status }) => status === "PENDING")
        ? 5_000
        : false,
  });
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [deleteTarget, setDeleteTarget] = useState<BarbicanOrder | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = KEY_MANAGER_LIST_IDS["secret-order"];
  const headingRef = useFocusOnFragment<HTMLHeadingElement>(headingId);
  const { triggerRef: deleteTriggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const {
    triggerRef: createTriggerRef,
    onCloseAutoFocus: onCreateCloseAutoFocus,
  } = useDialogFocusReturn(() => headingRef.current);
  const scope: MutationScope = { projectId, regionId };
  const columns = useMemo<ColumnDef<BarbicanOrder>[]>(
    () => [
      {
        id: "name",
        accessorFn: orderDisplayName,
        header: "Name",
        enableHiding: false,
        cell: ({ row }) => (
          <div className="max-w-[min(16rem,13cqw)] in-data-[layout=compact]:max-w-none">
            <ResourceNameCell
              href={resourceDetailHref("secret-order", row.original.id)}
              value={orderDisplayName(row.original)}
            />
          </div>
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
          idResourceKind: "secret-order",
        },
      },
      {
        accessorKey: "type",
        header: "Type",
        cell: ({ row }) => <Badge variant="outline">{row.original.type}</Badge>,
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <BarbicanStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "result",
        header: "Result",
        enableSorting: false,
        cell: ({ row }) => <OrderResultCell order={row.original} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "algorithm",
        accessorFn: (order) =>
          typeof order.meta.algorithm === "string" ? order.meta.algorithm : "",
        header: "Algorithm",
        cell: ({ getValue }) => (
          <span
            className="block max-w-[min(10rem,9cqw)] truncate in-data-[layout=compact]:max-w-none in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
            title={getValue<string>() || undefined}
          >
            {getValue<string>() || "-"}
          </span>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "bits",
        accessorFn: (order) =>
          typeof order.meta.bit_length === "number"
            ? order.meta.bit_length
            : null,
        header: "Bits",
        cell: ({ row }) =>
          typeof row.original.meta.bit_length === "number"
            ? String(row.original.meta.bit_length)
            : "-",
        meta: { fieldType: "number", visible: true },
      },
      {
        accessorKey: "created",
        header: "Age",
        meta: { fieldType: "date", dateDisplay: "age", visible: true },
      },
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-haspopup="dialog"
            title={`Delete ${orderDisplayName(row.original)}`}
            onClick={(event) => {
              deleteTriggerRef.current = event.currentTarget;
              setConfirmation("");
              setError(null);
              setDeleteTarget(row.original);
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
            <span className="sr-only">Delete order</span>
          </Button>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ],
    [deleteTriggerRef],
  );
  const remove = async () => {
    if (
      pending ||
      !deleteTarget ||
      confirmation !== orderDisplayName(deleteTarget)
    )
      return;
    setPending(true);
    setError(null);
    setMessage(null);
    const result = await deleteOrder(scope, deleteTarget.id);
    if (!result.ok) {
      setError(result.error.message);
      setPending(false);
      return;
    }
    deleteTriggerRef.current = null;
    await query.refetch();
    setDeleteTarget(null);
    setConfirmation("");
    if (!recordRemoval(result, confirmation)) setMessage(result.message);
    setPending(false);
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="text-2xl font-semibold"
          >
            Key Orders
          </h1>
          <p className="text-sm text-muted-foreground">
            Server-side symmetric and asymmetric key generation requests.
          </p>
        </div>
        <Button
          aria-haspopup="dialog"
          onClick={(event) => {
            createTriggerRef.current = event.currentTarget;
            setCreateOpen(true);
          }}
        >
          <Plus className="size-4" />
          Generate key
        </Button>
      </div>
      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      <DataTable
        columns={columns}
        data={query.data.items}
        refetch={query.refetch}
        isRefetching={query.isRefetching}
        resourceName="key order"
        emptyIcon={ScrollText}
        getRowId={(order) => order.id}
        compactLayout={compactOrderLayout}
      />
      <OrderCreateSheet
        open={createOpen}
        onCloseAutoFocus={onCreateCloseAutoFocus}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) clearCreateIntent();
        }}
        scope={scope}
        onCreated={async (success) => {
          setMessage(success);
          await query.refetch();
        }}
      />
      <MutationConfirmationDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setConfirmation("");
            setError(null);
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onConfirm={remove}
        pending={pending}
        title="Delete key order?"
        description="Deleting the order does not delete any secret or container already generated from it."
        confirmLabel="Delete order"
        pendingLabel="Deleting order"
        confirmDisabled={
          confirmation !== (deleteTarget ? orderDisplayName(deleteTarget) : "")
        }
        error={deleteTarget ? error : null}
        variant="destructive"
      >
        {deleteTarget ? (
          <div className="space-y-2">
            <Label htmlFor="delete-order-confirmation">
              Type{" "}
              <span className="font-mono wrap-anywhere">
                {orderDisplayName(deleteTarget)}
              </span>{" "}
              to confirm
            </Label>
            <Input
              id="delete-order-confirmation"
              value={confirmation}
              disabled={pending}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
