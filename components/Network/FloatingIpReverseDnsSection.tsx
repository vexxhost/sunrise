"use client";

import { useId, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import {
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";
import {
  editableFloatingIpPtrState,
  type FloatingIpInstanceBinding,
  type FloatingIpPtrSnapshot,
  normalizeFloatingIpPtrName,
} from "@/lib/openstack/floating-ip-dns";
import {
  changeFloatingIpReverseDnsAction,
  getFloatingIpReverseDnsAction,
} from "@/lib/openstack/floating-ip-dns-actions";

type PtrChange = Parameters<
  typeof changeFloatingIpReverseDnsAction
>[1]["change"];

export function FloatingIpReverseDnsSection({
  scope,
  floatingIpId,
  address,
  instance,
}: {
  scope: DesignateScope;
  floatingIpId: string;
  address: string;
  instance?: FloatingIpInstanceBinding;
}) {
  const queryClient = useQueryClient();
  const formId = useId();
  const [dialog, setDialog] = useState<{
    operation: PtrChange["operation"];
    previous: FloatingIpPtrSnapshot;
  }>();
  const [name, setName] = useState("");
  const [ttl, setTtl] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const queryPrefix = [
    scope.regionId,
    scope.projectId,
    "floating-ip-dns",
    "reverse-dns",
    floatingIpId,
    address,
  ];
  const target = { floatingIpId, expectedAddress: address, instance };
  const query = useQuery({
    queryKey: [...queryPrefix, instance ?? null],
    queryFn: () => getFloatingIpReverseDnsAction(scope, target),
    retry: false,
    refetchInterval: ({ state }) =>
      !state.error &&
      state.data &&
      (state.data.status.toUpperCase() === "PENDING" ||
        (state.data.status.toUpperCase() !== "ERROR" &&
          state.data.action.toUpperCase() !== "NONE"))
        ? 3_000
        : false,
  });
  const record = query.data;
  const canWrite = !query.isError && record?.writeAccess === "allowed";
  const readOnlyReason =
    record?.writeAccess === "allocation-dns"
      ? "Neutron allocation DNS settings are present."
      : record?.writeAccess === "read-only-role"
        ? "Your project role cannot change reverse DNS."
        : undefined;
  const state = canWrite ? editableFloatingIpPtrState(record) : null;
  const normalizedName = normalizeFloatingIpPtrName(name);
  const ttlValue = ttl === "" ? null : Number(ttl);
  const validTtl =
    ttlValue === null ||
    (Number.isInteger(ttlValue) && ttlValue >= 0 && ttlValue <= MAX_ZONE_TTL);

  function openDialog(operation: PtrChange["operation"]) {
    if (!state || !record || pending || query.isFetching) return;
    setDialog({
      operation,
      previous: {
        name: record.name,
        ttl: record.ttl,
        description: record.description,
      },
    });
    setName(record.name ?? "");
    setTtl(record.ttl?.toString() ?? "");
    setError(undefined);
  }

  function submit(change: PtrChange) {
    if (
      !dialog ||
      pending ||
      !canWrite ||
      change.operation !== dialog.operation
    )
      return;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await changeFloatingIpReverseDnsAction(scope, {
          ...target,
          previous: dialog.previous,
          change,
        });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setDialog(undefined);
        await queryClient.invalidateQueries({ queryKey: queryPrefix });
      } catch {
        setError(
          "Could not confirm the PTR change. Close this dialog and refresh before retrying.",
        );
      }
    });
  }

  return (
    <section className="space-y-3" aria-label="Reverse DNS">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Reverse DNS (PTR)</h3>
        <div className="flex flex-wrap gap-2">
          <Dialog
            open={dialog?.operation === "set"}
            onOpenChange={(open) => {
              if (open) openDialog("set");
              else if (!pending) setDialog(undefined);
            }}
          >
            {state && (
              <DialogTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending || query.isFetching}
                >
                  {state === "configured" ? <Pencil /> : <Plus />}
                  {state === "configured" ? "Edit PTR" : "Set PTR"}
                </Button>
              </DialogTrigger>
            )}
            <DialogContent
              className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-lg"
              showCloseButton={!pending}
            >
              <form
                className="min-w-0 space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (normalizedName && validTtl)
                    submit({
                      operation: "set",
                      name: normalizedName,
                      ttl: ttlValue,
                    });
                }}
              >
                <DialogHeader>
                  <DialogTitle>
                    {dialog?.previous.name ? "Edit PTR" : "Set PTR"}
                  </DialogTitle>
                  <DialogDescription>
                    Reverse DNS for {address}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-target`}>PTR target</Label>
                  <Input
                    id={`${formId}-target`}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="mail.example.org."
                    maxLength={MAX_ZONE_NAME}
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    disabled={pending}
                    aria-invalid={Boolean(name.trim() && !normalizedName)}
                  />
                  {name.trim() && !normalizedName && (
                    <p className="text-xs text-destructive">
                      Enter a fully qualified domain name.
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-ttl`}>TTL (seconds)</Label>
                  <Input
                    id={`${formId}-ttl`}
                    type="number"
                    min={0}
                    max={MAX_ZONE_TTL}
                    value={ttl}
                    onChange={(event) => setTtl(event.target.value)}
                    placeholder="Reverse zone default"
                    disabled={pending}
                  />
                  {dialog?.previous.name && (
                    <p className="text-xs text-muted-foreground">
                      The current effective TTL is shown. Leave blank to use the
                      reverse zone default.
                    </p>
                  )}
                </div>
                {error && <MutationAlert>{error}</MutationAlert>}
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => setDialog(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    loading={pending}
                    disabled={!normalizedName || !validTtl || !canWrite}
                  >
                    {dialog?.previous.name ? "Save PTR" : "Set PTR"}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
          {state === "configured" && (
            <Button
              variant="outline"
              tone="danger"
              size="sm"
              disabled={pending || query.isFetching}
              onClick={() => openDialog("clear")}
            >
              <Trash2 /> Clear PTR
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            loading={query.isFetching}
            aria-label="Refresh reverse DNS"
            onClick={() => void query.refetch()}
          >
            <RefreshCw /> Refresh
          </Button>
        </div>
      </div>
      <MutationConfirmationDialog
        open={dialog?.operation === "clear"}
        onOpenChange={(open) => {
          if (!open) setDialog(undefined);
        }}
        pending={pending}
        confirmDisabled={!canWrite}
        variant="destructive"
        title="Clear PTR"
        confirmLabel="Clear PTR"
        pendingLabel="Clearing PTR"
        description={
          <span className="[overflow-wrap:anywhere]">
            Remove {dialog?.previous.name} from {address}? The Floating IP and
            forward DNS records will be kept.
          </span>
        }
        onConfirm={() => submit({ operation: "clear" })}
        error={error}
      />
      {query.isError ? (
        <MutationAlert variant="warning">
          Reverse DNS is unavailable for this Floating IP.
        </MutationAlert>
      ) : !record ? (
        <p className="text-sm text-muted-foreground" role="status">
          Checking reverse DNS...
        </p>
      ) : (
        <dl className="divide-y rounded-md border text-sm [&>div]:grid [&>div]:gap-1 [&>div]:px-3 [&>div]:py-2.5 sm:[&>div]:grid-cols-[12rem_minmax(0,1fr)]">
          <div>
            <dt className="text-muted-foreground">PTR target</dt>
            <dd className="min-w-0">
              {record.name ? (
                <span className="flex items-center gap-2">
                  <code className="min-w-0 [overflow-wrap:anywhere]">
                    {record.name}
                  </code>
                  <CopyButton label="Copy PTR target" value={record.name} />
                </span>
              ) : (
                "No PTR configured"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              <DesignateStatus status={record.status} />
            </dd>
          </div>
          {record.ttl != null && (
            <div>
              <dt className="text-muted-foreground">TTL (seconds)</dt>
              <dd>{record.ttl}</dd>
            </div>
          )}
          {record.action.toUpperCase() !== "NONE" && (
            <div>
              <dt className="text-muted-foreground">Action</dt>
              <dd className="capitalize">{record.action.toLowerCase()}</dd>
            </div>
          )}
        </dl>
      )}
      {record && !query.isError && readOnlyReason && (
        <p className="text-sm text-muted-foreground">
          Read-only. {readOnlyReason}
        </p>
      )}
    </section>
  );
}
