"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ColumnDef } from "@tanstack/react-table";
import { ArrowRight, Database, Plus, RefreshCw, Trash2 } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { S3InventoryState } from "@/components/object-storage/S3InventoryState";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useS3Inventory, type InitialS3Inventory } from "@/hooks/queries/useS3Inventory";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { couldBeUnconfirmedWrite, type MutationScope } from "@/lib/mutations";
import type {
  OperationMessage,
  OperationRegistrationOptions,
} from "@/lib/operation-messages";
import { listBuckets, type Bucket, type ListBucketsResult } from "@/lib/s3/actions";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import {
  checkBucketDeletion,
  createBucket,
  deleteBucket,
} from "@/lib/s3/bucket-actions";
import { validateBucketName } from "@/lib/s3/bucket-validation";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";

type BucketsData = Extract<ListBucketsResult, { ok: true }>;
type BucketRemoval = Extract<OperationMessage, { kind: "s3-bucket-delete" }>;

const COMPACT_BUCKET_LAYOUT: CompactTableLayout<Bucket> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "creationDate", label: "Age", widthClassName: "w-24" },
  getRowLabel: (bucket) => bucket.name,
};

export function BucketsClient({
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
  initialResult: InitialS3Inventory<BucketsData>;
  restrictedReadId?: string;
}) {
  const router = useRouter();
  const { messages, registerOperation, stopCheckingBucketRemoval } =
    useOperations();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const inventoryScope = { projectId: activeProjectId, regionId: activeRegionId, roleArn: activeRoleArn };
  const {
    inventory,
    failure: inventoryFailure,
    status: inventoryStatus,
    scopeUnavailable,
    refetch,
    isFetching,
    isRefetching,
  } = useS3Inventory<BucketsData>({
    kind: "buckets",
    scope: inventoryScope,
    load: () => listBuckets(inventoryScope),
    initialResult,
    restrictedReadId,
  });
  const canUseRows = inventoryStatus === "ready";
  const [bucketName, setBucketName] = useState("");
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [createIntent, setCreateIntent] = useState(initiallyCreateOpen);
  const [createName, setCreateName] = useState("");
  const [createPending, setCreatePending] = useState<"create" | "check" | null>(
    null,
  );
  const [unconfirmedNames, setUnconfirmedNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const createInFlight = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    name: string;
    receipt?: BucketRemoval;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [presentCheck, setPresentCheck] = useState<string | null>(null);
  const deleteInFlight = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openBucketInput = useRef<HTMLInputElement>(null);
  const {
    triggerRef: deleteTriggerRef,
    onCloseAutoFocus: onDeleteCloseAutoFocus,
  } = useDialogFocusReturn(() => openBucketInput.current);
  const {
    triggerRef: createTrigger,
    onCloseAutoFocus: onCreateCloseAutoFocus,
  } = useDialogFocusReturn(() => openBucketInput.current);
  const scope = { projectId: activeProjectId, regionId: activeRegionId };
  const pendingRemovals = useMemo(() => {
    const entries = new Map<string, BucketRemoval>();
    for (const entry of messages) {
      if (
        entry.kind === "s3-bucket-delete" &&
        entry.state === "unverified" &&
        !entry.bucketRemovalCheckStopped &&
        !entries.has(entry.resourceId)
      ) {
        entries.set(entry.resourceId, entry);
      }
    }
    return entries;
  }, [messages]);
  const removalReceipt =
    deleteTarget &&
    (deleteTarget.receipt ?? pendingRemovals.get(deleteTarget.name));
  const createValidation = createName ? validateBucketName(createName) : null;
  const normalizedCreateName = createName.trim();
  const unconfirmed = unconfirmedNames.has(normalizedCreateName);
  const bucketListed =
    unconfirmed &&
    canUseRows &&
    inventory?.buckets.some(({ name }) => name === normalizedCreateName);

  if (createIntent !== initiallyCreateOpen) {
    setCreateIntent(initiallyCreateOpen);
    setCreateOpen(initiallyCreateOpen);
  }

  const handleCreateOpenChange = (nextOpen: boolean) => {
    setCreateOpen(nextOpen);
    if (!nextOpen) {
      clearCreateActionIntent();
      setCreateName("");
      setError(null);
    }
  };

  const columns = useMemo<ColumnDef<Bucket>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        enableHiding: false,
        cell: ({ row }) => (
          <ResourceNameCell
            href={canUseRows ? resourceDetailHref("bucket", row.original.name) : undefined}
            value={row.original.name}
          />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        accessorKey: "creationDate",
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
            aria-label={`Delete bucket ${row.original.name}`}
            title={canUseRows ? `Delete bucket ${row.original.name}` : "Refresh the bucket list before deleting"}
            disabled={!canUseRows}
            data-dialog-focus-key={`s3-bucket-remove:${row.original.name}`}
            onClick={(event) => {
              deleteTriggerRef.current = event.currentTarget;
              setDeleteError(null);
              setPresentCheck(null);
              setDeleteTarget({ name: row.original.name });
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
          </Button>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ],
    [canUseRows, deleteTriggerRef],
  );

  const open = () => {
    const trimmed = bucketName.trim();
    if (!trimmed || scopeUnavailable) return;
    router.push(`/object-storage/buckets/${encodeURIComponent(trimmed)}`);
  };

  const handleCreate = async () => {
    if (
      scopeUnavailable ||
      createInFlight.current ||
      !normalizedCreateName ||
      createValidation ||
      unconfirmed
    )
      return;
    createInFlight.current = true;
    setCreatePending("create");
    setError(null);
    setMessage(null);
    try {
      const result = await createBucket(scope, normalizedCreateName).catch(
        () => undefined,
      );
      if (!result || (!result.ok && couldBeUnconfirmedWrite(result.error))) {
        setUnconfirmedNames(
          (current) => new Set([...current, normalizedCreateName]),
        );
        return;
      }
      if (!result.ok) {
        if (result.error.code === "authentication-required") {
          startObjectStorageCredentialRefresh();
          return;
        }
        setError(result.error.message);
        return;
      }
      if (result.scope.regionId) {
        registerOperation({
          kind: "s3-bucket-create",
          resourceId: result.data.bucket,
          name: result.data.bucket,
          scope: {
            projectId: result.scope.projectId,
            regionId: result.scope.regionId,
          },
          requestId: result.requestId,
        });
      } else {
        setMessage(result.message);
      }
      await refetch();
      handleCreateOpenChange(false);
    } finally {
      createInFlight.current = false;
      setCreatePending(null);
    }
  };

  const checkCreate = async () => {
    if (scopeUnavailable || createInFlight.current || !unconfirmed) return;
    createInFlight.current = true;
    setCreatePending("check");
    setError(null);
    try {
      const { data: refreshed } = await refetch({ throwOnError: true });
      if (refreshed?.accessDenied) {
        setError("Your role cannot list buckets to check this request.");
      } else if (
        !refreshed?.buckets.some(({ name }) => name === normalizedCreateName)
      ) {
        setError("The bucket is not listed. Creation is still unconfirmed.");
      }
    } catch {
      setError("Could not check the bucket list. Try again.");
    } finally {
      createInFlight.current = false;
      setCreatePending(null);
    }
  };

  const recordBucketRemoval = (
    bucket: string,
    scope: MutationScope,
    requestId: string | undefined,
    verified: boolean,
    options: OperationRegistrationOptions,
  ) => {
    if (scope.regionId) {
      registerOperation(
        {
          kind: "s3-bucket-delete",
          resourceId: bucket,
          name: bucket,
          scope: {
            projectId: scope.projectId,
            regionId: scope.regionId,
          },
          requestId,
          ...(!verified ? { unconfirmed: true } : {}),
        },
        options,
      );
    } else if (verified) {
      setMessage(`Bucket ${bucket} was deleted.`);
    }
  };

  const finishRemoval = async () => {
    deleteTriggerRef.current = null;
    await refetch().catch(() => undefined);
    setDeleteTarget(null);
  };

  const handleDelete = async () => {
    if (!deleteTarget || scopeUnavailable || deleteInFlight.current || (!removalReceipt && !canUseRows)) return;
    const bucket = deleteTarget.name;
    deleteInFlight.current = true;
    setDeleting(true);
    setDeleteError(null);
    setPresentCheck(null);
    setMessage(null);
    try {
      if (removalReceipt) {
        setDeleteTarget({ name: bucket, receipt: removalReceipt });
        const result = await checkBucketDeletion(scope, bucket);
        if (!result.ok) {
          if (result.error.code === "authentication-required")
            startObjectStorageCredentialRefresh();
          else setDeleteError(result.error.message);
        } else if (result.data === "present") {
          setDeleteError(result.message);
          setPresentCheck(removalReceipt.key);
        } else {
          recordBucketRemoval(
            bucket,
            result.scope,
            removalReceipt.requestId,
            true,
            {
              verifiedBucketRemovalKey: removalReceipt.key,
            },
          );
          await finishRemoval();
        }
        return;
      }

      const bucketLinksBeforeDelete = new Set(
        messages
          .filter(
            (entry) =>
              (entry.kind === "s3-bucket-create" ||
                entry.kind === "s3-upload") &&
              entry.resourceId === bucket,
          )
          .map(({ key }) => key),
      );
      const result = await deleteBucket(scope, bucket).catch(() => undefined);
      if (
        !result ||
        (result.ok
          ? !result.data.confirmedRemoval
          : couldBeUnconfirmedWrite(result.error) ||
            result.error.code === "not-found")
      ) {
        recordBucketRemoval(
          bucket,
          result?.scope ?? scope,
          result?.ok ? result.requestId : result?.error.requestId,
          false,
          { bucketLinksBeforeDelete },
        );
        return;
      }
      if (!result.ok) {
        if (result.error.code === "authentication-required")
          startObjectStorageCredentialRefresh();
        else setDeleteError(result.error.message);
        return;
      }
      recordBucketRemoval(bucket, result.scope, result.requestId, true, {
        bucketLinksBeforeDelete,
      });
      await finishRemoval();
    } catch {
      setDeleteError("Could not check the bucket. Try again.");
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Buckets</h1>
          <p className="text-sm text-muted-foreground">
            Buckets listed for the current Object Storage role.
          </p>
        </div>
        <Button
          ref={createTrigger}
          type="button"
          disabled={scopeUnavailable}
          onClick={() => {
            setError(null);
            handleCreateOpenChange(true);
          }}
        >
          <Plus className="size-4" />
          Create bucket
        </Button>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          open();
        }}
        className="flex flex-wrap items-end gap-2 border-b pb-4"
      >
        <div className="min-w-0 max-w-md flex-1 basis-44 space-y-1.5">
          <Label htmlFor="open-bucket-name">Open bucket by name</Label>
          <Input
            ref={openBucketInput}
            id="open-bucket-name"
            placeholder="my-bucket"
            value={bucketName}
            onChange={(event) => setBucketName(event.target.value)}
            autoComplete="off"
          />
        </div>
        <Button type="submit" variant="outline" disabled={scopeUnavailable || !bucketName.trim()}>
          Open
          <ArrowRight className="size-4" />
        </Button>
      </form>

      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      {error && !createOpen ? <MutationAlert>{error}</MutationAlert> : null}

      {(!scopeUnavailable ? [...pendingRemovals.values()] : []).map((receipt) => (
        <MutationAlert key={receipt.key} variant="warning">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 wrap-anywhere">
              Deletion unconfirmed:{" "}
              <span className="font-mono">{receipt.resourceId}</span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Check deletion of ${receipt.resourceId}`}
              onClick={(event) => {
                deleteTriggerRef.current = event.currentTarget;
                setDeleteError(null);
                setPresentCheck(null);
                setDeleteTarget({ name: receipt.resourceId, receipt });
              }}
            >
              <RefreshCw /> Check deletion
            </Button>
          </div>
        </MutationAlert>
      ))}

      <S3InventoryState
        resource="Bucket"
        status={inventoryStatus}
        failure={inventoryFailure}
        onRetry={() => void refetch()}
        isFetching={isFetching}
        deniedDetail={
          <p>
            Your role does not have <code>s3:ListAllMyBuckets</code>. You can
            still open buckets that your role can access by entering their names.
          </p>
        }
        staleDetail={
          <p>
            Showing the last complete bucket list. Refresh before opening or
            deleting buckets from this list.
          </p>
        }
      >
        {inventory ? (
          <DataTable
            compactLayout={COMPACT_BUCKET_LAYOUT}
            getRowId={({ name }) => name}
            columns={columns}
            data={inventory.buckets}
            refetch={refetch}
            isRefetching={isRefetching}
            resourceName="bucket"
            emptyIcon={Database}
          />
        ) : null}
      </S3InventoryState>

      <Dialog
        open={createOpen && !scopeUnavailable}
        onOpenChange={(nextOpen) => {
          if (createInFlight.current) return;
          handleCreateOpenChange(nextOpen);
        }}
      >
        <DialogContent
          showCloseButton={!createPending}
          onCloseAutoFocus={onCreateCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle>Create bucket</DialogTitle>
            <DialogDescription>
              Bucket names must be unique in this RGW namespace.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="create-bucket-name">Bucket name</Label>
              <Input
                id="create-bucket-name"
                value={createName}
                onChange={(event) => {
                  setCreateName(event.target.value);
                  setError(null);
                }}
                placeholder="project-artifacts"
                disabled={!!createPending}
                autoComplete="off"
                aria-invalid={createValidation ? true : undefined}
              />
              <p className="text-xs text-muted-foreground">
                3-63 lowercase letters, numbers, periods, or hyphens.
              </p>
            </div>
            {createValidation ? (
              <MutationAlert>{createValidation}</MutationAlert>
            ) : null}
            {createOpen && error ? (
              <MutationAlert>{error}</MutationAlert>
            ) : null}
            {unconfirmed ? (
              <MutationAlert variant="warning">
                {bucketListed
                  ? "The bucket is now in the bucket list."
                  : "Object Storage did not confirm creation. Check the bucket list before trying again."}
              </MutationAlert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={!!createPending}
                onClick={() =>
                  !createInFlight.current && handleCreateOpenChange(false)
                }
              >
                Cancel
              </Button>
              {bucketListed ? (
                <Link
                  className={buttonVariants()}
                  href={resourceDetailHref("bucket", normalizedCreateName)}
                >
                  Open bucket <ArrowRight />
                </Link>
              ) : unconfirmed ? (
                <Button
                  type="button"
                  onClick={checkCreate}
                  loading={createPending === "check"}
                >
                  <RefreshCw /> Check bucket list
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={!normalizedCreateName || !!createValidation}
                  loading={createPending === "create"}
                >
                  <Plus className="size-4" /> Create bucket
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <MutationConfirmationDialog
        open={deleteTarget !== null && !scopeUnavailable}
        onCloseAutoFocus={onDeleteCloseAutoFocus}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteInFlight.current) setDeleteTarget(null);
        }}
        onConfirm={handleDelete}
        pending={deleting}
        confirmDisabled={scopeUnavailable || (!removalReceipt && !canUseRows)}
        title={
          removalReceipt ? "Bucket deletion unconfirmed" : "Delete bucket?"
        }
        description={
          removalReceipt
            ? "Object Storage did not confirm removal. Checking looks up the bucket without sending another delete request."
            : "The bucket must be empty, including all object versions. This action cannot be undone."
        }
        confirmLabel={removalReceipt ? "Check removal status" : "Delete bucket"}
        pendingLabel={
          removalReceipt ? "Checking removal status" : "Deleting bucket"
        }
        error={deleteTarget ? deleteError : null}
        variant={removalReceipt ? "default" : "destructive"}
      >
        {deleteTarget ? (
          <div className="rounded-md border px-3 py-2 font-mono text-sm break-all">
            {deleteTarget.name}
          </div>
        ) : null}
        {removalReceipt && presentCheck === removalReceipt.key ? (
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>
              Stop checking to return to the current bucket list. No delete
              request will be sent.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (deleteInFlight.current) return;
                stopCheckingBucketRemoval(removalReceipt.key);
                setDeleteTarget(null);
              }}
            >
              Stop checking
            </Button>
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
