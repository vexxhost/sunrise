"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { ApplicationCredentialCreateSheet } from "@/components/Identity/ApplicationCredentialCreateSheet";
import { ApplicationCredentialSecretDialog } from "@/components/Identity/ApplicationCredentialSecretDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { deleteApplicationCredentialAction } from "@/lib/openstack/application-credential-actions";
import {
  listApplicationCredentialsAction,
  type ApplicationCredentialPageData,
} from "@/lib/openstack/application-credentials";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";
import type { MutationScope } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type {
  ApplicationCredential,
  CreatedApplicationCredential,
} from "@/types/openstack";

const compactCredentialLayout: CompactTableLayout<ApplicationCredential> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "expires_at", label: "Expires", widthClassName: "w-32" },
  getRowLabel: (credential) => credential.name,
  fullWidthDetails: ["id", "description", "roles", "actions"],
};

function expirationValue(value: string | null) {
  const timestamp = value
    ? Date.parse(normalizeOpenStackTimestamp(value))
    : NaN;
  return Number.isNaN(timestamp)
    ? undefined
    : new Date(timestamp).toISOString();
}

function expirationCell(value: string | null, observedAt: number) {
  if (value === null)
    return <span className="text-muted-foreground">Never</span>;
  const timestamp = Date.parse(normalizeOpenStackTimestamp(value));
  if (Number.isNaN(timestamp)) {
    return <span className="text-muted-foreground">Unknown</span>;
  }

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <time dateTime={new Date(timestamp).toISOString()}>
        {formatUtcTimestamp(value)}
      </time>
      {timestamp <= observedAt ? (
        <Badge variant="destructive">Expired</Badge>
      ) : null}
    </span>
  );
}

function CredentialListText({ value }: { value?: string | null }) {
  return (
    <span
      className="block max-w-[min(16rem,10cqw)] truncate in-data-[layout=compact]:max-w-none in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
      title={value || undefined}
    >
      {value || "-"}
    </span>
  );
}

export function ApplicationCredentialsClient({
  activeProjectId,
  activeRegionId,
  initiallyCreateOpen = false,
  initialData,
}: {
  activeProjectId: string;
  activeRegionId: string;
  initiallyCreateOpen?: boolean;
  initialData: ApplicationCredentialPageData;
}) {
  const clearCreateActionIntent = useClearCreateActionIntent();
  const { data, isRefetching, refetch } = useQuery({
    queryKey: [activeProjectId, "identity", "application-credentials"],
    queryFn: () => listApplicationCredentialsAction(),
    initialData,
    retry: false,
  });
  const [createOpen, setCreateOpen] = useState(initiallyCreateOpen);
  const [created, setCreated] = useState<CreatedApplicationCredential | null>(
    null,
  );
  const [createdMessage, setCreatedMessage] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ApplicationCredential | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const scope: MutationScope = {
    projectId: activeProjectId,
    regionId: activeRegionId,
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting || deleteConfirmation !== deleteTarget.name) {
      return;
    }
    setDeleting(true);
    setError(null);
    const result = await deleteApplicationCredentialAction(
      scope,
      deleteTarget.id,
    );
    setDeleting(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }

    setDeleteTarget(null);
    setDeleteConfirmation("");
    setMessage(result.message);
    await refetch();
  };

  const columns = useMemo<ColumnDef<ApplicationCredential>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        enableHiding: false,
        cell: ({ row }) => (
          <div className="max-w-[min(16rem,13cqw)] in-data-[layout=compact]:max-w-none">
            <ResourceNameCell
              href={resourceDetailHref(
                "application-credential",
                row.original.id,
              )}
              value={row.original.name}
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
          idResourceKind: "application-credential",
        },
      },
      {
        accessorKey: "description",
        header: "Description",
        cell: ({ row }) => (
          <CredentialListText value={row.original.description} />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "roles",
        accessorFn: (credential) =>
          credential.roles.map(({ name }) => name).join(", "),
        header: "Roles",
        cell: ({ getValue }) => (
          <CredentialListText value={getValue<string>()} />
        ),
        meta: { fieldType: "string", visible: true },
      },
      {
        id: "accessRules",
        accessorFn: (credential) => credential.access_rules.length,
        header: "Access Rules",
        cell: ({ row }) => String(row.original.access_rules.length),
        meta: { fieldType: "number", visible: true },
      },
      {
        id: "expires_at",
        accessorFn: (credential) => expirationValue(credential.expires_at),
        header: "Expires",
        sortUndefined: "last",
        cell: ({ row }) =>
          expirationCell(row.original.expires_at, data.observedAt),
        meta: { fieldType: "date", dateDisplay: "custom", visible: true },
      },
      {
        accessorKey: "unrestricted",
        header: "Delegation",
        cell: ({ row }) => (
          <Badge
            variant={row.original.unrestricted ? "destructive" : "outline"}
          >
            {row.original.unrestricted ? "Allowed" : "Blocked"}
          </Badge>
        ),
        meta: { fieldType: "boolean", visible: true },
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
            title={`Delete ${row.original.name}`}
            aria-label={`Delete ${row.original.name}`}
            onClick={(event) => {
              deleteTrigger.current = event.currentTarget;
              setError(null);
              setDeleteConfirmation("");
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
    [data.observedAt],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Application Credentials</h1>
          <p className="text-sm text-muted-foreground">
            Create project-scoped credentials for automation without sharing
            your interactive sign-in.
          </p>
        </div>
        <Button
          ref={createTrigger}
          type="button"
          onClick={() => {
            setError(null);
            setCreateOpen(true);
          }}
        >
          <Plus className="size-4" />
          Create credential
        </Button>
      </div>

      {message ? (
        <MutationAlert variant="success">{message}</MutationAlert>
      ) : null}
      {error && !deleteTarget ? <MutationAlert>{error}</MutationAlert> : null}

      <DataTable
        columns={columns}
        compactLayout={compactCredentialLayout}
        data={data.credentials}
        refetch={refetch}
        isRefetching={isRefetching}
        resourceName="application credential"
        emptyIcon={KeyRound}
        getRowId={(credential) => credential.id}
      />

      <ApplicationCredentialCreateSheet
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) clearCreateActionIntent();
        }}
        roles={data.roles}
        serviceTypes={data.serviceTypes}
        scope={scope}
        onCreated={async (credential, successMessage) => {
          await refetch();
          setCreatedMessage(successMessage);
          setCreated(credential);
        }}
      />

      <ApplicationCredentialSecretDialog
        credential={created}
        authUrl={data.authUrl}
        regionId={activeRegionId}
        onClose={() => {
          setCreated(null);
          setMessage(createdMessage);
          setCreatedMessage(null);
        }}
      />

      <MutationConfirmationDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setDeleteConfirmation("");
            setError(null);
          }
        }}
        onConfirm={handleDelete}
        onCloseAutoFocus={(event) => {
          const trigger = deleteTrigger.current;
          deleteTrigger.current = null;
          const target = trigger?.getClientRects().length
            ? trigger
            : createTrigger.current;
          if (!target) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
        pending={deleting}
        title="Delete application credential?"
        description="Workloads using this credential will immediately lose access. This cannot be undone."
        confirmLabel="Delete credential"
        pendingLabel="Deleting credential"
        confirmDisabled={deleteConfirmation !== deleteTarget?.name}
        error={deleteTarget ? error : null}
        variant="destructive"
      >
        {deleteTarget ? (
          <div className="space-y-2">
            <Label
              className="block leading-normal wrap-anywhere"
              htmlFor="delete-application-credential-confirmation"
            >
              Type <span className="font-mono">{deleteTarget.name}</span> to
              confirm
            </Label>
            <Input
              id="delete-application-credential-confirmation"
              value={deleteConfirmation}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              autoComplete="off"
            />
          </div>
        ) : null}
      </MutationConfirmationDialog>
    </div>
  );
}
