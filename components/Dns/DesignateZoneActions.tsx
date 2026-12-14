"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { globalSearchIndexKey } from "@/lib/global-search";
import { mutateDesignateZoneAction } from "@/lib/openstack/designate-actions";
import type { DesignateZone } from "@/lib/openstack/designate-server";
import {
  canChangePrimaryZone,
  canDeleteZone,
  canRefreshSecondaryZone,
  MAX_ZONE_DESCRIPTION,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
  secondaryZonePrimaryServersSchema,
  type ZoneMutation,
} from "@/lib/openstack/designate-zone-input";
import {
  DNS_ZONE_HEADING_ID,
  dnsZoneListHref,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";

type Scope = { regionId: string; projectId: string };
const requestFailed =
  "Could not confirm the zone change. Refresh before trying again.";

function zoneFormFields(zone?: DesignateZone) {
  return {
    name: zone?.name ?? "",
    email: zone?.email ?? "",
    description: zone?.description ?? "",
    ttl: zone?.ttl != null ? String(zone.ttl) : "",
  };
}

export function DesignateZoneEditor({
  scope,
  zone,
  getFocusFallback,
}: {
  scope: Scope;
  zone?: DesignateZone;
  getFocusFallback?: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(getFocusFallback);

  return (
    <DesignateZoneEditorDialog
      scope={scope}
      zone={zone}
      open={open}
      onOpenChange={setOpen}
      onCloseAutoFocus={onCloseAutoFocus}
      onCreated={skipFocusReturn}
      trigger={
        zone ? (
          <EditActionButton
            ref={triggerRef}
            label="Edit DNS zone"
            disabled={!canChangePrimaryZone(zone, "update")}
          />
        ) : (
          <Button ref={triggerRef}>
            <Plus />
            Create zone
          </Button>
        )
      }
    />
  );
}

export function DesignateZoneEditorDialog({
  scope,
  zone,
  open,
  onOpenChange,
  onCloseAutoFocus,
  onCreated,
  trigger,
}: {
  scope: Scope;
  zone?: DesignateZone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onCreated?: () => void;
  trigger?: ReactNode;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const formId = useId();
  const [initial, setInitial] = useState(() => zoneFormFields(zone));
  const [form, setForm] = useState(initial);
  const [version, setVersion] = useState(zone?.version);
  const [type, setType] = useState<"PRIMARY" | "SECONDARY">("PRIMARY");
  const [primaryServers, setPrimaryServers] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const edit = Boolean(zone);
  const title = edit ? "Edit zone" : "Create DNS zone";
  const secondary = !edit && type === "SECONDARY";
  const changed = (key: keyof typeof form) =>
    form[key].trim() !== initial[key].trim();
  const dirty = changed("email") || changed("description") || changed("ttl");
  const editable = !zone || canChangePrimaryZone(zone, "update");

  function changeOpen(next: boolean) {
    if (pending) return;
    if (next) {
      const current = zoneFormFields(zone);
      setInitial(current);
      setForm(current);
      setVersion(zone?.version);
      setType("PRIMARY");
      setPrimaryServers("");
      setError(undefined);
    }
    onOpenChange(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !editable || (edit && !dirty)) return;
    const ttl = form.ttl === "" ? undefined : Number(form.ttl);
    const masters = secondary
      ? secondaryZonePrimaryServersSchema.safeParse(
          primaryServers
            .split(/\r?\n/)
            .map((server) => server.trim())
            .filter(Boolean),
        )
      : undefined;
    if (masters && !masters.success) {
      setError(
        masters.error.issues[0]?.message ?? "Review the primary servers.",
      );
      return;
    }
    setError(undefined);
    const input: ZoneMutation = zone
      ? {
          operation: "update",
          zoneId: zone.id,
          version,
          fields: {
            email: changed("email") ? form.email : undefined,
            description: changed("description") ? form.description : undefined,
            ttl: changed("ttl") ? ttl : undefined,
          },
        }
      : masters
        ? {
            operation: "create-secondary",
            fields: {
              name: form.name,
              description: form.description,
              masters: masters.data,
            },
          }
        : { operation: "create", fields: { ...form, ttl } };
    startTransition(async () => {
      try {
        const result = await mutateDesignateZoneAction(scope, input);
        if (!result.ok) {
          setError(result.error.message);
          if (result.error.code === "conflict" && zone) {
            void queryClient.invalidateQueries({
              queryKey: [scope.regionId, scope.projectId, "designate", "zones"],
              exact: true,
            });
            router.refresh();
          }
          return;
        }
        if (result.data && result.scope.regionId) {
          registerOperation({
            kind: "dns-zone-create",
            scope: {
              projectId: result.scope.projectId,
              regionId: result.scope.regionId,
            },
            resourceId: result.data.id,
            name: result.data.name,
            requestId: result.requestId,
          });
        }
        const key = [scope.regionId, scope.projectId, "designate", "zones"];
        const refreshZones = queryClient.invalidateQueries({
          queryKey: key,
          exact: true,
        });
        void queryClient.invalidateQueries({
          queryKey: globalSearchIndexKey(scope.regionId, scope.projectId),
          exact: true,
        });
        if (result.data) {
          onCreated?.();
          onOpenChange(false);
          router.push(
            `${resourceDetailHref("dns-zone", result.data.id)}#${DNS_ZONE_HEADING_ID}`,
          );
        } else if (zone) {
          await Promise.all([
            refreshZones,
            queryClient.invalidateQueries({ queryKey: [...key, zone.id] }),
          ]);
          startTransition(() => onOpenChange(false));
        } else {
          onOpenChange(false);
        }
      } catch {
        setError(requestFailed);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-xl grid-cols-1 overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              {zone?.name ?? "DNS zone in the active project."}
            </DialogDescription>
          </DialogHeader>
          {!edit && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-type`}>Zone type</Label>
                <Select
                  value={type}
                  disabled={pending}
                  onValueChange={(value) => {
                    if (value !== "PRIMARY" && value !== "SECONDARY") return;
                    setType(value);
                    setError(undefined);
                  }}
                >
                  <SelectTrigger id={`${formId}-type`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PRIMARY">Primary</SelectItem>
                    <SelectItem value="SECONDARY">Secondary</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-name`}>Zone name</Label>
                <Input
                  id={`${formId}-name`}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="example.org."
                  maxLength={MAX_ZONE_NAME}
                  required
                  disabled={pending}
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                />
              </div>
            </>
          )}
          {secondary ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-primary-servers`}>
                Primary servers
              </Label>
              <Textarea
                id={`${formId}-primary-servers`}
                aria-describedby={`${formId}-primary-servers-help`}
                className="resize-y font-mono"
                placeholder={"192.0.2.10\n192.0.2.11:5300"}
                rows={3}
                required
                disabled={pending}
                autoCapitalize="none"
                spellCheck={false}
                value={primaryServers}
                onChange={(event) => setPrimaryServers(event.target.value)}
              />
              <p
                id={`${formId}-primary-servers-help`}
                className="text-sm text-muted-foreground"
              >
                One IPv4 address per line. Port 53 is used unless a port is
                specified.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-email`}>SOA email</Label>
                <Input
                  id={`${formId}-email`}
                  type="email"
                  placeholder="dns-admin@example.org"
                  maxLength={255}
                  required
                  disabled={pending}
                  value={form.email}
                  onChange={(event) =>
                    setForm({ ...form, email: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-ttl`}>Default TTL (seconds)</Label>
                <Input
                  id={`${formId}-ttl`}
                  type="number"
                  min={0}
                  max={MAX_ZONE_TTL}
                  step={1}
                  placeholder={edit ? undefined : "Cloud default"}
                  required={edit && initial.ttl !== ""}
                  disabled={pending}
                  value={form.ttl}
                  onChange={(event) =>
                    setForm({ ...form, ttl: event.target.value })
                  }
                />
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={`${formId}-description`}>Description</Label>
            <Textarea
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
              onClick={() => changeOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={!editable || (edit && !dirty)}
            >
              {edit ? "Save changes" : "Create zone"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DesignateZoneDetailActions({
  scope,
  zone,
}: {
  scope: Scope;
  zone: DesignateZone;
}) {
  const router = useRouter();
  const actionsGroup = useRef<HTMLDivElement>(null);
  const getFocusFallback = () => actionsGroup.current;
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const provisioning = zone.status === "PENDING";

  useEffect(() => {
    if (!provisioning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [router, provisioning]);

  if (zone.type !== "PRIMARY" && zone.type !== "SECONDARY") return null;

  return (
    <div
      ref={actionsGroup}
      role="group"
      aria-label="DNS zone actions"
      tabIndex={-1}
      className="flex flex-wrap gap-2"
    >
      {zone.type === "PRIMARY" && (
        <DesignateZoneEditor
          scope={scope}
          zone={zone}
          getFocusFallback={getFocusFallback}
        />
      )}
      <Button
        ref={triggerRef}
        variant="outline"
        tone="danger"
        aria-haspopup="dialog"
        disabled={!canDeleteZone(zone)}
        onClick={() => setDeleteOpen(true)}
      >
        <Trash2 /> Delete
      </Button>
      {deleteOpen && (
        <DesignateZoneDeleteDialog
          scope={scope}
          zone={zone}
          onClose={() => setDeleteOpen(false)}
          onCloseAutoFocus={(event, deleted) => {
            if (deleted) event.preventDefault();
            else onCloseAutoFocus(event);
          }}
          onDeleted={() => router.replace(dnsZoneListHref())}
        />
      )}
    </div>
  );
}

export function DesignateSecondaryZoneRefresh({
  scope,
  zone,
  hasPrimaryServers,
  transferredAt,
}: {
  scope: Scope;
  zone: DesignateZone;
  hasPrimaryServers: boolean;
  transferredAt?: string | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { regionId, projectId } = scope;
  const { id } = zone;
  const lastTransfer = useRef(transferredAt);
  const [request, setRequest] = useState<{ before?: string | null }>();
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const observed = Boolean(
    request && transferredAt && transferredAt !== request.before,
  );
  const waiting = Boolean(request && !observed && !expired);
  const allowed = hasPrimaryServers && canRefreshSecondaryZone(zone);

  useEffect(() => {
    if (lastTransfer.current === transferredAt) return;
    lastTransfer.current = transferredAt;
    void queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "designate", "zones", id, "recordsets"],
      exact: true,
    });
  }, [queryClient, regionId, projectId, id, transferredAt]);

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 3_000);
    const timeout = window.setTimeout(() => setExpired(true), 45_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
    };
  }, [router, waiting]);

  function refresh() {
    if (!allowed || pending || waiting) return;
    setRequest(undefined);
    setExpired(false);
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await mutateDesignateZoneAction(scope, {
          operation: "refresh-secondary",
          zoneId: id,
        });
        if (result.ok) setRequest({ before: transferredAt });
        else setError(result.error.message);
        router.refresh();
      } catch {
        setError("Could not confirm the transfer check request.");
      }
    });
  }

  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        size="sm"
        loading={pending}
        disabled={!allowed || waiting}
        onClick={refresh}
      >
        <RefreshCw /> Check for updates
      </Button>
      {error ? (
        <MutationAlert>{error}</MutationAlert>
      ) : request ? (
        <p role="status" className="text-sm text-muted-foreground">
          {observed
            ? "New transfer received."
            : expired
              ? "No new transfer observed. The zone may already be current."
              : "Transfer check requested."}
        </p>
      ) : null}
    </div>
  );
}

export function DesignateZoneDeleteDialog({
  scope,
  zone,
  onClose,
  onCloseAutoFocus,
  onDeleted,
}: {
  scope: Scope;
  zone: DesignateZone;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event, deleted: boolean) => void;
  onDeleted?: () => void;
}) {
  const { registerOperation } = useOperations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirmationId = useId();
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const deleted = useRef(false);
  const canDelete = confirmation === zone.name && canDeleteZone(zone);

  function confirmDelete() {
    if (pending || !canDelete) return;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await mutateDesignateZoneAction(scope, {
          operation: "delete",
          zoneId: zone.id,
          confirmation,
        });
        const key = [scope.regionId, scope.projectId, "designate", "zones"];
        if (!result.ok) {
          setError(result.error.message);
          if (result.error.code === "conflict") {
            void queryClient.invalidateQueries({ queryKey: key, exact: true });
            router.refresh();
          }
          return;
        }
        deleted.current = true;
        if (
          result.status === "success" &&
          result.data &&
          result.scope.regionId
        ) {
          registerOperation({
            kind: "dns-zone-delete",
            resourceId: result.data.id,
            name: result.data.name,
            requestId: result.requestId,
            scope: {
              projectId: result.scope.projectId,
              regionId: result.scope.regionId,
            },
          });
        }
        void queryClient.invalidateQueries({
          queryKey: [...key, zone.id],
          refetchType: "none",
        });
        void queryClient.invalidateQueries({
          queryKey: globalSearchIndexKey(scope.regionId, scope.projectId),
          exact: true,
        });
        await queryClient.invalidateQueries({ queryKey: key, exact: true });
        onClose();
        onDeleted?.();
      } catch {
        setError(requestFailed);
      }
    });
  }

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={(event) => onCloseAutoFocus?.(event, deleted.current)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Delete DNS zone?"
      description={
        <>
          Delete{" "}
          <strong className="[overflow-wrap:anywhere]">{zone.name}</strong>
          {zone.type === "SECONDARY"
            ? " and its transferred records from Designate? The upstream zone will not be changed."
            : " and all of its recordsets? This cannot be undone."}
        </>
      }
      variant="destructive"
      confirmLabel="Delete zone"
      pendingLabel="Requesting deletion"
      pending={pending}
      error={error}
      confirmDisabled={!canDelete}
      onConfirm={confirmDelete}
    >
      <div className="min-w-0 space-y-2">
        <Label
          htmlFor={confirmationId}
          className="block [overflow-wrap:anywhere]"
        >
          Type <span className="font-mono">{zone.name}</span> to confirm
        </Label>
        <Input
          id={confirmationId}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={MAX_ZONE_NAME}
          disabled={pending}
        />
      </div>
    </MutationConfirmationDialog>
  );
}
