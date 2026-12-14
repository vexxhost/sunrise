"use client";

import { useRecordsetOperation } from "@/components/Dns/useRecordsetOperation";

import { Plus, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, useTransition, type FormEvent } from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  hasDesignateServiceBindingRevisionAction,
  mutateDesignateRecordsetAction,
} from "@/lib/openstack/designate-actions";
import {
  canChangeRecordset,
  isRecordsetType,
  isServiceBindingRecordsetType,
  recordsetExamples,
  recordsetOwnerError,
  recordsetTypes,
  resolveRecordsetName,
  reverseZoneFamily,
  type RecordsetMutation,
  type RecordsetType,
} from "@/lib/openstack/designate-recordset-input";
import {
  MAX_ZONE_DESCRIPTION,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";
import type { DesignateRecordset } from "@/lib/openstack/designate-server";

const valueHints: Partial<Record<RecordsetType, string>> = {
  CAA: "Flags, tag, value. IODEF URLs use mailto:, http://, or https://.",
  HTTPS:
    "Priority, fully qualified target name, and optional service parameters.",
  NS: "Authoritative nameserver hostnames for the child zone.",
  PTR: "Destination DNS name, not an IP address.",
  SRV: "Priority, weight, port, target hostname.",
  SVCB: "Priority, fully qualified target name, and optional service parameters.",
};

function formValues(recordset?: DesignateRecordset) {
  return {
    name: recordset?.name ?? "",
    type: (recordset && isRecordsetType(recordset.type)
      ? recordset.type
      : "A") as RecordsetType,
    records: recordset?.records.join("\n") ?? "",
    description: recordset?.description ?? "",
    ttl: recordset?.ttl == null ? "" : String(recordset.ttl),
  };
}

export function DesignateRecordsetActions({
  regionId,
  projectId,
  zoneId,
  zoneName,
  zoneReady,
  recordset,
  onChanged,
  getFocusFallback,
  mutate,
  allowDelegation = false,
}: {
  regionId: string;
  projectId: string;
  zoneId: string;
  zoneName: string;
  zoneReady: boolean;
  recordset?: DesignateRecordset;
  onChanged: () => Promise<unknown>;
  getFocusFallback: () => HTMLElement | null;
  allowDelegation?: boolean;
  mutate?: (
    input: RecordsetMutation,
  ) => ReturnType<typeof mutateDesignateRecordsetAction>;
}) {
  const formId = useId();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const [dialog, setDialog] = useState<"editor" | "delete" | null>(null);
  const [initial, setInitial] = useState(() => formValues(recordset));
  const [form, setForm] = useState(initial);
  const [version, setVersion] = useState(recordset?.version);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const serviceBindingRevision = useQuery({
    queryKey: [regionId, projectId, "designate", "service-binding-revision"],
    queryFn: () =>
      hasDesignateServiceBindingRevisionAction({ regionId, projectId }),
    enabled: dialog === "editor" && !recordset,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const canEdit =
    zoneReady && (!recordset || canChangeRecordset(recordset, "update"));
  const canDelete =
    zoneReady && !!recordset && canChangeRecordset(recordset, "delete");
  const preview =
    !recordset && resolveRecordsetName(form.name, zoneName, form.type);
  const reverseFamily =
    form.type === "PTR" ? reverseZoneFamily(zoneName) : undefined;
  const nameError =
    !recordset && form.name.trim()
      ? preview
        ? recordsetOwnerError(preview, form.type, zoneName)
        : "Enter a name within this zone."
      : undefined;
  const valueHint = valueHints[form.type];
  const changed = (key: keyof typeof form) =>
    form[key].trim() !== initial[key].trim();
  const dirty = changed("records") || changed("ttl") || changed("description");
  const canSubmit =
    canEdit &&
    (recordset
      ? dirty
      : !!preview &&
        !nameError &&
        (!isServiceBindingRecordsetType(form.type) ||
          serviceBindingRevision.data === true));

  function open(next: "editor" | "delete", trigger: HTMLButtonElement) {
    if (pending) return;
    triggerRef.current = trigger;
    const snapshot = formValues(recordset);
    setInitial(snapshot);
    setForm(snapshot);
    setVersion(recordset?.version);
    setError(undefined);
    setDialog(next);
  }

  function restoreFocus(event: Event) {
    onCloseAutoFocus(event);
    if (event.defaultPrevented) return;
    const target = getFocusFallback();
    target?.focus();
    if (target && target.ownerDocument.activeElement === target)
      event.preventDefault();
  }

  const trackRecordset = useRecordsetOperation();
  function run(input: RecordsetMutation) {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await (mutate
          ? mutate(input)
          : mutateDesignateRecordsetAction(
              { regionId, projectId },
              zoneId,
              input,
            ));
        if (!result.ok) {
          setError(result.error.message);
          if (result.error.code === "conflict") void onChanged();
          return;
        }
        trackRecordset(result);
        if (input.operation === "delete") triggerRef.current = null;
        await onChanged();
        startTransition(() => setDialog(null));
      } catch {
        setError(
          "Could not confirm the recordset change. Refresh before trying again.",
        );
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !canSubmit) return;
    const ttl = form.ttl === "" ? null : Number(form.ttl);
    const records = form.records
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);
    run(
      recordset
        ? {
            operation: "update",
            recordsetId: recordset.id,
            version,
            fields: {
              records: changed("records") ? records : undefined,
              description: changed("description")
                ? form.description
                : undefined,
              ttl: changed("ttl") ? ttl : undefined,
            },
          }
        : {
            operation: "create",
            fields: {
              name: form.name,
              type: form.type,
              records,
              ttl,
              description: form.description || undefined,
            },
          },
    );
  }

  const target = recordset
    ? `${recordset.type} recordset for ${recordset.name}`
    : "";
  return (
    <div className="flex items-center justify-end gap-1 in-data-[layout=compact]:justify-start">
      {recordset ? (
        <EditActionButton
          compact
          label={`Edit ${target}`}
          aria-haspopup="dialog"
          disabled={!canEdit}
          showTooltip={dialog === null}
          onClick={(event) => open("editor", event.currentTarget)}
        />
      ) : (
        <Button
          aria-haspopup="dialog"
          disabled={!canEdit}
          onClick={(event) => open("editor", event.currentTarget)}
        >
          <Plus /> Add recordset
        </Button>
      )}
      <Dialog
        open={dialog === "editor"}
        onOpenChange={(next) => {
          if (!pending && !next) setDialog(null);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-xl"
          onCloseAutoFocus={restoreFocus}
          showCloseButton={!pending}
        >
          <form className="min-w-0 space-y-4" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>
                {recordset ? "Edit recordset" : "Add recordset"}
              </DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {target || zoneName}
              </DialogDescription>
            </DialogHeader>
            {!recordset && (
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-name`}>Name</Label>
                  <Input
                    id={`${formId}-name`}
                    required
                    maxLength={MAX_ZONE_NAME}
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={
                      reverseFamily === 4
                        ? "IPv4 address or reverse name"
                        : reverseFamily === 6
                          ? "IPv6 address or reverse name"
                          : form.type === "SRV"
                            ? "_sip._tcp"
                            : "@ or www"
                    }
                    aria-invalid={!!nameError}
                    aria-describedby={
                      nameError ? `${formId}-name-error` : undefined
                    }
                    disabled={pending}
                    value={form.name}
                    onChange={(event) =>
                      setForm({ ...form, name: event.target.value })
                    }
                  />
                  {preview && !nameError && (
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {preview}
                    </p>
                  )}
                  {nameError && (
                    <p
                      id={`${formId}-name-error`}
                      className="text-sm text-destructive"
                    >
                      {nameError}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-type`}>Type</Label>
                  <Select
                    value={form.type}
                    disabled={pending}
                    onValueChange={(type) => {
                      if (isRecordsetType(type)) setForm({ ...form, type });
                    }}
                  >
                    <SelectTrigger id={`${formId}-type`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {recordsetTypes
                        .filter(
                          (type) =>
                            (type !== "NS" || allowDelegation) &&
                            (!isServiceBindingRecordsetType(type) ||
                              serviceBindingRevision.data === true),
                        )
                        .map((type) => (
                          <SelectItem key={type} value={type}>
                            {type}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-values`}>Values (one per line)</Label>
              <Textarea
                id={`${formId}-values`}
                className="max-h-56 min-h-24 max-w-full resize-y font-mono [overflow-wrap:anywhere]"
                wrap="soft"
                autoCapitalize="none"
                spellCheck={false}
                required
                placeholder={recordsetExamples[form.type]}
                aria-describedby={
                  valueHint ? `${formId}-values-hint` : undefined
                }
                disabled={pending}
                value={form.records}
                onChange={(event) =>
                  setForm({ ...form, records: event.target.value })
                }
              />
              {valueHint && (
                <p
                  id={`${formId}-values-hint`}
                  className="text-sm text-muted-foreground"
                >
                  {valueHint}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ttl`}>TTL (seconds)</Label>
              <Input
                id={`${formId}-ttl`}
                type="number"
                step={1}
                min={0}
                max={MAX_ZONE_TTL}
                placeholder="Zone default"
                disabled={pending}
                value={form.ttl}
                onChange={(event) =>
                  setForm({ ...form, ttl: event.target.value })
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-description`}>Description</Label>
              <Input
                id={`${formId}-description`}
                maxLength={MAX_ZONE_DESCRIPTION}
                disabled={pending}
                value={form.description}
                onChange={(event) =>
                  setForm({ ...form, description: event.target.value })
                }
              />
            </div>
            {error && <MutationAlert>{error}</MutationAlert>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={!canSubmit}>
                {recordset ? "Save changes" : "Add recordset"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {recordset && (
        <>
          <Button
            type="button"
            variant="ghost"
            tone="danger"
            size="icon-sm"
            aria-label={`Delete ${target}`}
            aria-haspopup="dialog"
            title={`Delete ${target}`}
            disabled={!canDelete}
            onClick={(event) => open("delete", event.currentTarget)}
          >
            <Trash2 />
          </Button>
          <MutationConfirmationDialog
            open={dialog === "delete"}
            onCloseAutoFocus={restoreFocus}
            onOpenChange={(next) => {
              if (!next) setDialog(null);
            }}
            title="Delete recordset?"
            description={
              <>
                Remove all values in the{" "}
                <strong className="[overflow-wrap:anywhere]">{target}</strong>?
              </>
            }
            variant="destructive"
            confirmLabel="Delete recordset"
            pending={pending}
            error={error}
            confirmDisabled={!canDelete}
            onConfirm={() => {
              if (canDelete && !pending)
                run({
                  operation: "delete",
                  recordsetId: recordset.id,
                  version,
                });
            }}
          />
        </>
      )}
    </div>
  );
}
