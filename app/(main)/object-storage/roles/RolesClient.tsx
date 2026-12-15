"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { IamRoleCreateSheet } from "@/components/object-storage/IamRoleCreateSheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useIamRoleRecovery, type IamRoleRecovery } from "@/hooks/useIamRoleRecovery";
import { couldBeUnconfirmedWrite, type MutationScope } from "@/lib/mutations";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import { RoleDetailsDialog } from "../RoleDetailsDialog";
import {
  checkIamRole,
  deleteIamRole,
  listRoles,
  type IamRoleSummary,
  type ListRolesResult,
} from "@/lib/s3/role-actions";

type RoleRemoval = Extract<IamRoleRecovery, { action: "delete" }>;

type InitialRolesResult = Exclude<
  ListRolesResult,
  { ok: false; needsAuth: true }
>;

class RoleInventoryScopeError extends Error {}

function formatSessionDuration(seconds: number | null) {
  if (seconds === null) return "-";
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

export function RolesClient({
  activeProjectId,
  activeRegionId,
  activeRoleArn,
  initiallyCreateOpen = false,
  initialResult,
  restrictedReadId,
}: {
  activeProjectId: string;
  activeRegionId: string;
  activeRoleArn: string;
  initiallyCreateOpen?: boolean;
  initialResult: InitialRolesResult;
  restrictedReadId?: string;
}) {
  const clearCreateActionIntent = useClearCreateActionIntent();
  const router = useRouter();
  const queryClient = useQueryClient();
  const inventoryKey = useMemo(
    () => ["s3", activeProjectId, "roles", activeRegionId, activeRoleArn],
    [activeProjectId, activeRegionId, activeRoleArn],
  );
  useEffect(() => {
    // A server-side denial supersedes any inventory cached during prior access.
    if (restrictedReadId) {
      queryClient.removeQueries({ queryKey: inventoryKey, exact: true });
    }
  }, [inventoryKey, queryClient, restrictedReadId]);
  const {
    data: cachedInventory,
    error: inventoryError,
    isFetchedAfterMount,
    isFetching,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: restrictedReadId
      ? [...inventoryKey, restrictedReadId]
      : inventoryKey,
    queryFn: async () => {
      const result = await listRoles();
      if (!result.ok) {
        if (result.needsAuth) {
          startObjectStorageCredentialRefresh();
          throw new RoleInventoryScopeError("Object Storage sign-in is required.");
        }
        throw new Error(result.error);
      }
      if (result.activeRoleArn !== activeRoleArn) {
        router.refresh();
        throw new RoleInventoryScopeError("The active Object Storage role changed.");
      }
      return result;
    },
    initialData: initialResult.ok ? initialResult : undefined,
    refetchOnMount: initialResult.ok ? true : "always",
    retry: false,
  });
  const scopeUnavailable =
    !activeRoleArn || inventoryError instanceof RoleInventoryScopeError;
  const inventory = scopeUnavailable ? undefined : cachedInventory;
  const inventoryFailure =
    inventoryError?.message ??
    (!initialResult.ok && !isFetchedAfterMount ? initialResult.error : null);
  const staleInventory = !!inventoryFailure && !!inventory && !inventory.accessDenied;
  const canEditInventory = !!inventory && !inventory.accessDenied && !staleInventory;
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [createIntent, setCreateIntent] = useState(initiallyCreateOpen);
  const [deleteTarget, setDeleteTarget] = useState<RoleRemoval | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [presentCheck, setPresentCheck] = useState(false);
  const deleteInFlight = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef: createTriggerRef, onCloseAutoFocus: onCreateCloseAutoFocus } =
    useDialogFocusReturn(() => headingRef.current);
  const { triggerRef: deleteTriggerRef, onCloseAutoFocus: onDeleteCloseAutoFocus } =
    useDialogFocusReturn(() => headingRef.current);
  const scope = useMemo<MutationScope>(() => ({
    projectId: activeProjectId,
    regionId: activeRegionId,
  }), [activeProjectId, activeRegionId]);
  const { entries, find, remember, forget } = useIamRoleRecovery(scope, activeRoleArn);
  const recovery = deleteTarget ? find("delete", deleteTarget.name) : undefined;
  const pendingRemovals = scopeUnavailable
    ? []
    : [...(entries?.values() ?? [])].filter(
        (entry): entry is RoleRemoval => entry.action === "delete",
      );
  if (createIntent !== initiallyCreateOpen) {
    setCreateIntent(initiallyCreateOpen);
    setCreateOpen(initiallyCreateOpen);
  }

  const handleCreateOpenChange = (nextOpen: boolean) => {
    setCreateOpen(nextOpen);
    if (!nextOpen) clearCreateActionIntent();
  };

  const handleChanged = useCallback(async (successMessage?: string) => {
    if (successMessage) setMessage(successMessage);
    setError(null);
    await refetch();
  }, [refetch]);

  const openDelete = useCallback((target: RoleRemoval, trigger: HTMLButtonElement) => {
    deleteTriggerRef.current = trigger;
    setError(null);
    setDeleteConfirmation("");
    setPresentCheck(false);
    setDeleteTarget(target);
  }, [deleteTriggerRef]);

  const finishDelete = async () => {
    deleteTriggerRef.current = null;
    await refetch().catch(() => undefined);
    setDeleteTarget(null);
    setDeleteConfirmation("");
  };

  const handleDelete = async () => {
    if (
      scopeUnavailable ||
      !deleteTarget ||
      deleteInFlight.current ||
      (!recovery && (!canEditInventory || deleteConfirmation !== deleteTarget.name))
    ) {
      return;
    }
    deleteInFlight.current = true;
    setDeleting(true);
    setPresentCheck(false);
    setError(null);
    setMessage(null);
    try {
      if (recovery?.action === "delete") {
        const result = await checkIamRole(scope, recovery.name);
        if (!result.ok) {
          if (result.error.code === "authentication-required") startObjectStorageCredentialRefresh();
          else setError(result.error.message);
          return;
        }
        if (result.data.status === "present" && result.data.roleId === recovery.roleId) {
          setPresentCheck(true);
          setError("The original role is still listed. Removal is unconfirmed.");
          return;
        }
        setMessage(result.data.status === "present"
          ? "The original role is no longer listed. The replacement role was not changed."
          : "The original role is no longer listed.");
        await finishDelete();
        forget(recovery);
        return;
      }
      const result = await deleteIamRole(scope, deleteTarget.name, deleteTarget.roleId)
        .catch(() => undefined);
      if (!result || (!result.ok && (couldBeUnconfirmedWrite(result.error) ||
          (result.error.code === "not-found" && result.error.requestAttempted !== false)))) {
        remember(deleteTarget);
        return;
      }
      if (!result.ok) {
        if (result.error.code === "authentication-required") {
          startObjectStorageCredentialRefresh();
          return;
        }
        setError(result.error.message);
        if (result.error.code === "conflict" && result.error.requestAttempted === false) {
          await finishDelete();
        }
        return;
      }
      setMessage(result.message);
      await finishDelete();
    } catch {
      setError("Could not check the role list. Try again.");
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  const roleDialog = useCallback((role: IamRoleSummary, trigger: ReactNode) => (
    <RoleDetailsDialog
      roleName={role.name}
      roleArn={role.arn}
      scope={canEditInventory ? scope : undefined}
      trigger={trigger}
      onChanged={() => handleChanged()}
    />
  ), [canEditInventory, handleChanged, scope]);

  const columns = useMemo<ColumnDef<IamRoleSummary>[]>(() => [
    {
      accessorKey: "name",
      header: "Name",
      enableHiding: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <ResourceNameCell
            value={row.original.name}
            renderTrigger={(trigger) => roleDialog(row.original, trigger)}
          />
          {row.original.isActive ? (
            <Badge variant="secondary">Current</Badge>
          ) : null}
        </div>
      ),
      meta: { fieldType: "string", visible: true },
    },
    {
      accessorKey: "arn",
      header: "ARN",
      cell: ({ row }) => (
        <IDCell
          value={row.original.arn}
          copyLabel="Copy ARN"
          renderTrigger={(trigger) => roleDialog(row.original, trigger)}
        />
      ),
      meta: { fieldType: "string", visible: true, monospace: true },
    },
    {
      accessorKey: "path",
      header: "Path",
      meta: { fieldType: "string", visible: true, monospace: true },
    },
    {
      accessorKey: "description",
      header: "Description",
      cell: ({ row }) => row.original.description ?? "-",
      meta: { fieldType: "string", visible: false },
    },
    {
      accessorKey: "createdAt",
      header: "Age",
      meta: { fieldType: "date", dateDisplay: "age", visible: true },
    },
    {
      accessorKey: "maxSessionDuration",
      header: "Max Session Duration",
      cell: ({ row }) => formatSessionDuration(row.original.maxSessionDuration),
      meta: { fieldType: "number", visible: false },
    },
    {
      accessorKey: "id",
      header: "Role ID",
      cell: ({ row }) =>
        row.original.id ? <IDCell value={row.original.id} /> : "-",
      meta: { fieldType: "string", visible: false, monospace: true },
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
          aria-label={`Delete role ${row.original.name}`}
          title={
            row.original.isActive
              ? "The current access role cannot be deleted"
              : !row.original.id ? "Role ID unavailable"
              : !canEditInventory ? "Refresh the role list before deleting"
              : `Delete ${row.original.name}`
          }
          disabled={!canEditInventory || row.original.isActive || !row.original.id}
          data-dialog-focus-key={`s3-iam-role-remove:${row.original.id}`}
          onClick={(event) => {
            if (row.original.id) openDelete({
              action: "delete",
              name: row.original.name,
              roleId: row.original.id,
            }, event.currentTarget);
          }}
          tone="danger"
        >
          <Trash2 className="size-4" />
        </Button>
      ),
      meta: { fieldType: "string", visible: true },
    },
  ], [canEditInventory, roleDialog, openDelete]);

  const retryListing = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={isFetching}
      onClick={() => void refetch()}
    >
      <RefreshCw />
      Retry role listing
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">Roles</h1>
          <p className="text-sm text-muted-foreground">
            Manage assumable roles and permissions in the active RGW account.
          </p>
        </div>
        <Button
          ref={createTriggerRef}
          type="button"
          disabled={scopeUnavailable}
          onClick={() => {
            setError(null);
            setCreateOpen(true);
          }}
        >
          <Plus className="size-4" />
          Create role
        </Button>
      </div>

      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      {error && !deleteTarget ? <MutationAlert>{error}</MutationAlert> : null}
      {pendingRemovals.map((entry) => (
        <MutationAlert key={entry.roleId} variant="warning">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 wrap-anywhere">
              Role deletion unconfirmed: <span className="font-mono">{entry.name}</span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Check deletion of ${entry.name}`}
              onClick={(event) => openDelete(entry, event.currentTarget)}
            >
              <RefreshCw /> Check deletion
            </Button>
          </div>
        </MutationAlert>
      ))}

      {staleInventory ? (
        <MutationAlert variant="warning" title="Role list could not be refreshed">
          <p>
            Showing the last complete role list. Refresh before editing or
            deleting roles.
          </p>
        </MutationAlert>
      ) : null}
      {!inventory || (inventory.accessDenied && inventoryFailure) ? (
        <MutationAlert
          variant={inventoryFailure ? "error" : "info"}
          title={inventoryFailure ? "Role list unavailable" : "Loading roles"}
        >
          <div className="flex flex-wrap items-center gap-2">
            {inventoryFailure ? <p>{inventoryFailure}</p> : null}
            {retryListing}
          </div>
        </MutationAlert>
      ) : inventory.accessDenied ? (
        <div className="flex gap-2 rounded-md border border-status-warning-border bg-status-warning-soft p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning" />
          <div>
            <div className="font-medium">Role listing not permitted</div>
            <div className="text-muted-foreground">
              RGW denied <code>iam:ListRoles</code> for the active role.
            </div>
            {inventory.denialRequestId && (
              <div className="mt-1 font-mono text-xs text-muted-foreground">
                Request ID: {inventory.denialRequestId}
              </div>
            )}
            <div className="mt-2">{retryListing}</div>
          </div>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={inventory.roles}
          refetch={refetch}
          isRefetching={isRefetching}
          resourceName="role"
          emptyIcon={ShieldCheck}
        />
      )}

      {!scopeUnavailable ? (
        <IamRoleCreateSheet
          activeRoleArn={activeRoleArn}
          open={createOpen}
          onOpenChange={handleCreateOpenChange}
          scope={scope}
          onChanged={handleChanged}
          onCloseAutoFocus={onCreateCloseAutoFocus}
        />
      ) : null}

      <MutationConfirmationDialog
        open={deleteTarget !== null}
        onCloseAutoFocus={onDeleteCloseAutoFocus}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteInFlight.current) {
            setDeleteTarget(null);
            setDeleteConfirmation("");
            setError(null);
          }
        }}
        onConfirm={handleDelete}
        pending={deleting}
        title={recovery ? "IAM role deletion unconfirmed" : "Delete IAM role?"}
        description={recovery
          ? "Check the role list for the original role ID without sending another delete request."
          : "The role must have no inline or attached policies. Deletion cannot be undone."}
        confirmLabel={recovery ? "Check removal status" : "Delete role"}
        pendingLabel={recovery ? "Checking removal status" : "Deleting role"}
        confirmDisabled={
          scopeUnavailable ||
          (!recovery && (!canEditInventory || deleteConfirmation !== deleteTarget?.name))
        }
        error={deleteTarget ? error : null}
        variant={recovery ? "default" : "destructive"}
      >
        {deleteTarget && !recovery ? (
          <div className="space-y-2">
            <Label className="inline-block wrap-anywhere" htmlFor="delete-iam-role-confirmation">
              Type <span className="font-mono">{deleteTarget.name}</span> to
              confirm
            </Label>
            <Input
              id="delete-iam-role-confirmation"
              value={deleteConfirmation}
              disabled={deleting}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              autoComplete="off"
            />
          </div>
        ) : null}
        {recovery ? (
          <div className="space-y-2">
            <p className="wrap-anywhere font-mono text-sm">{recovery.name}</p>
            {presentCheck ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={deleting}
                onClick={() => {
                  if (deleteInFlight.current) return;
                  setDeleteTarget(null);
                  setError(null);
                  forget(recovery);
                }}
              >
                Stop checking
              </Button>
            ) : null}
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
