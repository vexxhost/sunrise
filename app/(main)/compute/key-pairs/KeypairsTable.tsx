"use client";

import { DataTable } from "@/components/DataTable";
import { KeyRound, Trash2 } from "lucide-react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Keypair } from "@/types/openstack";
import { ColumnDef } from "@tanstack/react-table";
import { keypairTableQueryOptions } from "@/hooks/queries/useServers";
import { RESOURCE_NAME } from "./constants";
import { useState, useTransition } from "react";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { deleteKeypairAction } from "@/lib/openstack/nova-actions";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { KEY_PAIR_LIST_ID } from "@/lib/resource-detail-paths";

export const keypairColumns: ColumnDef<Keypair>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }: { row: { original: Keypair } }) => (
      <ResourceLink
        href={`/compute/key-pairs/${encodeURIComponent(row.original.name)}`}
      >
        {row.original.name}
      </ResourceLink>
    ),
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "type",
    header: "Type",
    cell: ({ row }: { row: { original: Keypair } }) => row.original.type,
    meta: {
      fieldType: "string",
      monospace: true,
      visible: true,
    },
  },
  {
    accessorKey: "fingerprint",
    header: "Fingerprint",
    cell: ({ row }: { row: { original: Keypair } }) => row.original.fingerprint,
    meta: {
      fieldType: "string",
      monospace: true,
      visible: true,
    },
  },
  {
    accessorKey: "public_key",
    header: "Public Key",
    cell: ({ row }: { row: { original: Keypair } }) => {
      const key = row.original.public_key;
      return key.length > 50 ? `${key.substring(0, 50)}...` : key;
    },
    meta: {
      fieldType: "string",
      monospace: true,
      visible: true,
    },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: {
      fieldType: "date",
      dateDisplay: "age",
      visible: true,
    },
  },
];

interface KeypairsTableProps {
  regionId: string | undefined;
  projectId: string | undefined;
}

export function KeypairsTable({ regionId, projectId }: KeypairsTableProps) {
  const queryClient = useQueryClient();
  const { data, isRefetching, refetch } = useSuspenseQuery(
    keypairTableQueryOptions(regionId, projectId),
  );
  const [deleteTargets, setDeleteTargets] = useState<Keypair[]>([]);
  const [deletedCount, setDeletedCount] = useState(0);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById(KEY_PAIR_LIST_ID),
  );

  const deleteKeypairs = () => {
    if (isPending || !deleteTargets.length || !projectId || !regionId) return;
    startTransition(async () => {
      setDeleteError(null);
      const failures: string[] = [];
      const failedTargets: Keypair[] = [];
      for (const keypair of deleteTargets) {
        const result = await deleteKeypairAction(
          { projectId, regionId },
          keypair.name,
        );
        if (!result.ok) {
          failedTargets.push(keypair);
          failures.push(`${keypair.name}: ${result.error.message}`);
        }
      }
      const removed = deleteTargets.length - failedTargets.length;
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "keypairs"],
      });
      if (removed > 0) triggerRef.current = null;
      setDeleteTargets(failedTargets);
      if (failures.length) {
        setDeletedCount((count) => count + removed);
        setDeleteError(failures.join(" "));
      }
    });
  };

  return (
    <section id={KEY_PAIR_LIST_ID} tabIndex={-1} aria-label="Key pairs list">
      <DataTable
        data={data}
        isRefetching={isRefetching}
        refetch={refetch}
        columns={keypairColumns}
        resourceName={RESOURCE_NAME}
        emptyIcon={KeyRound}
        getRowId={(keypair) => keypair.name}
        rowActions={[
          {
            label: "Delete",
            icon: Trash2,
            variant: "destructive",
            onClick: (rows, trigger) => {
              triggerRef.current = trigger;
              setDeleteError(null);
              setDeletedCount(0);
              setDeleteTargets(rows);
            },
          },
        ]}
      />
      <MutationConfirmationDialog
        open={deleteTargets.length > 0}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTargets([]);
            setDeleteError(null);
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        title="Delete key pairs?"
        description="Instances that already use these public keys are not changed, but the key pairs cannot be selected for future launches."
        confirmLabel="Delete key pairs"
        pendingLabel="Deleting"
        pending={isPending}
        error={
          deleteError && deletedCount > 0
            ? `${deletedCount} ${deletedCount === 1 ? "key pair was" : "key pairs were"} deleted. ${deleteError}`
            : deleteError
        }
        variant="destructive"
        onConfirm={deleteKeypairs}
      >
        <div className="max-h-36 overflow-y-auto rounded-md border px-3 py-2 text-sm">
          {deleteTargets.map((keypair) => (
            <div key={keypair.name} className="py-1">
              {keypair.name}
            </div>
          ))}
        </div>
      </MutationConfirmationDialog>
    </section>
  );
}
