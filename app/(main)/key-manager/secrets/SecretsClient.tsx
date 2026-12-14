"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, Trash2, Vault } from "lucide-react";

import { BarbicanStatus } from "@/components/KeyManager/BarbicanStatus";
import { SecretCreateSheet } from "@/components/KeyManager/SecretCreateSheet";
import {
  SecretExpiration,
  secretDisplayName,
  secretExpirationValue,
} from "@/components/KeyManager/SecretPresentation";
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
import { secretsQueryOptions } from "@/hooks/queries/useBarbican";
import { deleteSecretAction } from "@/lib/openstack/barbican-actions";
import type { MutationScope } from "@/lib/mutations";
import {
  KEY_MANAGER_LIST_IDS,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
import type { BarbicanPage, BarbicanSecret } from "@/types/openstack";

const compactSecretLayout: CompactTableLayout<BarbicanSecret> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: secretDisplayName,
  fullWidthDetails: ["id", "actions"],
};

export function SecretsClient({
  initiallyCreateOpen,
  initialData,
  projectId,
  regionId,
}: {
  initiallyCreateOpen: boolean;
  initialData: BarbicanPage<BarbicanSecret>;
  projectId: string;
  regionId: string;
}) {
  const clearCreateIntent = useClearCreateActionIntent();
  const query = useQuery({
    ...secretsQueryOptions(regionId, projectId),
    initialData,
    retry: false,
  });
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [deleteTarget, setDeleteTarget] = useState<BarbicanSecret | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = KEY_MANAGER_LIST_IDS["secret"];
  const headingRef = useFocusOnFragment<HTMLHeadingElement>(headingId);
  const { triggerRef: deleteTriggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const {
    triggerRef: createTriggerRef,
    onCloseAutoFocus: onCreateCloseAutoFocus,
  } = useDialogFocusReturn(() => headingRef.current);
  const scope: MutationScope = { projectId, regionId };
  const columns = useMemo<ColumnDef<BarbicanSecret>[]>(
    () => [
      {
        id: "name",
        accessorFn: secretDisplayName,
        header: "Name",
        enableHiding: false,
        cell: ({ row }) => (
          <div className="max-w-[min(16rem,13cqw)] in-data-[layout=compact]:max-w-none">
            <ResourceNameCell
              href={resourceDetailHref("secret", row.original.id)}
              value={secretDisplayName(row.original)}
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
          idResourceKind: "secret",
        },
      },
      {
        accessorKey: "secret_type",
        header: "Type",
        cell: ({ row }) => (
          <Badge variant="outline" className="whitespace-normal wrap-anywhere">
            {row.original.secret_type}
          </Badge>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <BarbicanStatus status={row.original.status} />,
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "algorithm",
        header: "Algorithm",
        cell: ({ row }) => (
          <span
            className="block max-w-[min(12rem,11cqw)] truncate in-data-[layout=compact]:max-w-none in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
            title={row.original.algorithm ?? undefined}
          >
            {row.original.algorithm || "-"}
          </span>
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "expiration",
        accessorFn: (secret) => secretExpirationValue(secret.expiration),
        header: "Expires",
        sortUndefined: "last",
        cell: ({ row }) => (
          <SecretExpiration expiration={row.original.expiration} />
        ),
        meta: { fieldType: "date", dateDisplay: "custom", visible: true },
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
            <span className="sr-only">Delete secret</span>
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
    const result = await deleteSecretAction(scope, deleteTarget.id);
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
            Secrets
          </h1>
          <p className="text-sm text-muted-foreground">
            Protected values and key material stored by OpenStack Barbican.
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
          Create secret
        </Button>
      </div>
      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      {error && !deleteTarget ? <MutationAlert>{error}</MutationAlert> : null}
      <DataTable
        columns={columns}
        data={query.data.items}
        refetch={query.refetch}
        isRefetching={query.isRefetching}
        resourceName="secret"
        emptyIcon={Vault}
        getRowId={(secret) => secret.id}
        compactLayout={compactSecretLayout}
      />
      <SecretCreateSheet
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
        title="Delete secret?"
        description="Applications using this secret will lose access. Secrets with registered consumers must be detached first."
        confirmLabel="Delete secret"
        pendingLabel="Deleting secret"
        confirmDisabled={
          confirmation !== (deleteTarget?.name || deleteTarget?.id)
        }
        error={deleteTarget ? error : null}
        variant="destructive"
      >
        {deleteTarget ? (
          <div className="space-y-2">
            <Label htmlFor="delete-secret-confirmation">
              Type{" "}
              <span className="font-mono wrap-anywhere">
                {deleteTarget.name || deleteTarget.id}
              </span>{" "}
              to confirm
            </Label>
            <Input
              id="delete-secret-confirmation"
              value={confirmation}
              disabled={pending}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
            />
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
