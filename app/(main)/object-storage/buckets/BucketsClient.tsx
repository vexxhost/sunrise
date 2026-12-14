"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ColumnDef } from "@tanstack/react-table";
import { ArrowRight, Database, Plus, RefreshCw, Trash2 } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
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
import { bucketsQueryOptions } from "@/hooks/queries/useBuckets";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { couldBeUnconfirmedWrite } from "@/lib/mutations";
import type { Bucket } from "@/lib/s3/actions";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import { createBucket, deleteBucket } from "@/lib/s3/bucket-actions";
import { validateBucketName } from "@/lib/s3/bucket-validation";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";

type BucketsData = {
  buckets: Bucket[];
  accessDenied: boolean;
};

const COMPACT_BUCKET_LAYOUT: CompactTableLayout<Bucket> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "creationDate", label: "Age", widthClassName: "w-24" },
  getRowLabel: (bucket) => bucket.name,
};

export function BucketsClient({
  activeProjectId,
  activeRegionId,
  initiallyCreateOpen = false,
  initialData,
}: {
  activeProjectId: string;
  activeRegionId: string;
  initiallyCreateOpen?: boolean;
  initialData: BucketsData;
}) {
  const router = useRouter();
  const { messages, registerOperation } = useOperations();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const {
    data = initialData,
    refetch,
    isRefetching,
  } = useQuery({
    ...bucketsQueryOptions(activeProjectId),
    initialData,
  });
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
  const [deleteTarget, setDeleteTarget] = useState<Bucket | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const openBucketInput = useRef<HTMLInputElement>(null);
  const {
    triggerRef: createTrigger,
    onCloseAutoFocus: onCreateCloseAutoFocus,
  } = useDialogFocusReturn(() => openBucketInput.current);
  const scope = { projectId: activeProjectId, regionId: activeRegionId };
  const createValidation = createName ? validateBucketName(createName) : null;
  const normalizedCreateName = createName.trim();
  const unconfirmed = unconfirmedNames.has(normalizedCreateName);
  const bucketListed =
    unconfirmed &&
    !data.accessDenied &&
    data.buckets.some(({ name }) => name === normalizedCreateName);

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
            href={resourceDetailHref("bucket", row.original.name)}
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
            title={`Delete bucket ${row.original.name}`}
            onClick={(event) => {
              deleteTrigger.current = event.currentTarget;
              setError(null);
              setDeleteTarget(row.original);
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
          </Button>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ],
    [],
  );

  const open = () => {
    const trimmed = bucketName.trim();
    if (!trimmed) return;
    router.push(`/object-storage/buckets/${encodeURIComponent(trimmed)}`);
  };

  const handleCreate = async () => {
    if (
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
    if (createInFlight.current || !unconfirmed) return;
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

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    const bucket = deleteTarget.name;
    const bucketLinksBeforeDelete = new Set(
      messages
        .filter(
          (entry) =>
            (entry.kind === "s3-bucket-create" || entry.kind === "s3-upload") &&
            entry.resourceId === bucket,
        )
        .map(({ key }) => key),
    );
    setDeleting(true);
    setError(null);
    setMessage(null);
    const result = await deleteBucket(scope, bucket);
    setDeleting(false);
    if (!result.ok) {
      if (result.error.code === "authentication-required") {
        startObjectStorageCredentialRefresh();
        return;
      }
      setError(result.error.message);
      return;
    }
    deleteTrigger.current = null;
    setDeleteTarget(null);
    if (result.data.confirmedRemoval && result.scope.regionId) {
      registerOperation(
        {
          kind: "s3-bucket-delete",
          resourceId: result.data.bucket,
          name: result.data.bucket,
          scope: {
            projectId: result.scope.projectId,
            regionId: result.scope.regionId,
          },
          requestId: result.requestId,
        },
        { bucketLinksBeforeDelete },
      );
    } else {
      setMessage(result.message);
    }
    await refetch();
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
        <Button type="submit" variant="outline" disabled={!bucketName.trim()}>
          Open
          <ArrowRight className="size-4" />
        </Button>
      </form>

      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      {error && !deleteTarget && !createOpen ? (
        <MutationAlert>{error}</MutationAlert>
      ) : null}

      {data.accessDenied && (
        <MutationAlert variant="warning" title="Bucket listing not permitted">
          Your role does not have <code>s3:ListAllMyBuckets</code>. You can
          still open any bucket that the role can access by entering its name
          above.
        </MutationAlert>
      )}

      <DataTable
        compactLayout={COMPACT_BUCKET_LAYOUT}
        getRowId={({ name }) => name}
        columns={columns}
        data={data.buckets}
        refetch={refetch}
        isRefetching={isRefetching}
        resourceName="bucket"
        emptyIcon={Database}
      />

      <Dialog
        open={createOpen}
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
        open={deleteTarget !== null}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = deleteTrigger.current;
          deleteTrigger.current = null;
          if (trigger?.getClientRects().length)
            trigger.focus({ preventScroll: true });
          else openBucketInput.current?.focus();
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
        onConfirm={handleDelete}
        pending={deleting}
        title="Delete bucket?"
        description="The bucket must be empty, including all object versions. This action cannot be undone."
        confirmLabel="Delete bucket"
        pendingLabel="Deleting bucket"
        error={deleteTarget ? error : null}
        variant="destructive"
      >
        {deleteTarget ? (
          <div className="rounded-md border px-3 py-2 font-mono text-sm break-all">
            {deleteTarget.name}
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
