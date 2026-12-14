"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Package, Plus, Trash2 } from "lucide-react";

import { ContainerCreateSheet } from "@/components/KeyManager/ContainerCreateSheet";
import { BarbicanStatus } from "@/components/KeyManager/BarbicanStatus";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { containersQueryOptions } from "@/hooks/queries/useBarbican";
import { deleteContainerAction } from "@/lib/openstack/barbican-actions";
import { containerDisplayName } from "@/lib/openstack/barbican-presentation";
import type { MutationScope } from "@/lib/mutations";
import {
  KEY_MANAGER_LIST_IDS,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
import type {
  BarbicanContainer,
  BarbicanPage,
  BarbicanSecret,
} from "@/types/openstack";

const compactContainerLayout: CompactTableLayout<BarbicanContainer> = {
  breakpoint: "wide",
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: containerDisplayName,
  fullWidthDetails: ["id", "actions"],
};

export function ContainersClient({
  initiallyCreateOpen,
  initialData,
  projectId,
  regionId,
  secrets,
}: {
  initiallyCreateOpen: boolean;
  initialData: BarbicanPage<BarbicanContainer>;
  projectId: string;
  regionId: string;
  secrets: BarbicanSecret[];
}) {
  const clearCreateIntent = useClearCreateActionIntent();
  const query = useQuery({
    ...containersQueryOptions(regionId, projectId),
    initialData,
    retry: false,
  });
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [deleteTarget, setDeleteTarget] = useState<BarbicanContainer | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = KEY_MANAGER_LIST_IDS["secret-container"];
  const headingRef = useFocusOnFragment<HTMLHeadingElement>(headingId);
  const { triggerRef: deleteTriggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const {
    triggerRef: createTriggerRef,
    onCloseAutoFocus: onCreateCloseAutoFocus,
  } = useDialogFocusReturn(() => headingRef.current);
  const scope: MutationScope = { projectId, regionId };
  const columns = useMemo<ColumnDef<BarbicanContainer>[]>(
    () => [
      {
        id: "name",
        accessorFn: containerDisplayName,
        header: "Name",
        enableHiding: false,
        cell: ({ row }) => (
          <div className="max-w-[min(16rem,13cqw)] in-data-[layout=compact]:max-w-none">
            <ResourceNameCell
              href={resourceDetailHref("secret-container", row.original.id)}
              value={containerDisplayName(row.original)}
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
          idResourceKind: "secret-container",
        },
      },
      {
        accessorKey: "type",
        header: "Type",
        cell: ({ row }) => <Badge variant="outline">{row.original.type}</Badge>,
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "secrets",
        accessorFn: (container) => container.secret_refs.length,
        header: "Secrets",
        meta: { fieldType: "number", visible: true },
      },
      {
        id: "consumers",
        accessorFn: (container) => container.consumers.length,
        header: "Consumers",
        meta: { fieldType: "number", visible: true },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <BarbicanStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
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
            title={`Delete ${row.original.name || row.original.id}`}
            onClick={(event) => {
              deleteTriggerRef.current = event.currentTarget;
              setConfirmation("");
              setError(null);
              setDeleteTarget(row.original);
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
            <span className="sr-only">Delete container</span>
          </Button>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ],
    [deleteTriggerRef],
  );
  const remove = async () => {
    if (
      !deleteTarget ||
      pending ||
      confirmation !== (deleteTarget.name || deleteTarget.id)
    )
      return;
    setPending(true);
    setError(null);
    const result = await deleteContainerAction(scope, deleteTarget.id);
    if (!result.ok) {
      setError(result.error.message);
      setPending(false);
      return;
    }
    deleteTriggerRef.current = null;
    await query.refetch();
    setDeleteTarget(null);
    setConfirmation("");
    setMessage(result.message);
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
            Secret Containers
          </h1>
          <p className="text-sm text-muted-foreground">
            Typed groups of related Barbican secret references.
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
          Create container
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
        resourceName="secret container"
        emptyIcon={Package}
        getRowId={(container) => container.id}
        compactLayout={compactContainerLayout}
      />
      <ContainerCreateSheet
        open={createOpen}
        onCloseAutoFocus={onCreateCloseAutoFocus}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) clearCreateIntent();
        }}
        scope={scope}
        secrets={secrets}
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
        title="Delete secret container?"
        description="The referenced secrets are retained, but applications using this container will lose access."
        confirmLabel="Delete container"
        pendingLabel="Deleting container"
        confirmDisabled={
          confirmation !== (deleteTarget?.name || deleteTarget?.id)
        }
        error={deleteTarget ? error : null}
        variant="destructive"
      >
        {deleteTarget ? (
          <div className="space-y-2">
            <Label htmlFor="delete-container-confirmation">
              Type{" "}
              <span className="font-mono wrap-anywhere">
                {deleteTarget.name || deleteTarget.id}
              </span>{" "}
              to confirm
            </Label>
            <Input
              id="delete-container-confirmation"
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
