"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
  useTransition,
} from "react";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { globalSearchIndexKey } from "@/lib/global-search";
import { mutateDesignatePrimaryZoneAction } from "@/lib/openstack/designate-actions";
import type { DesignateZone } from "@/lib/openstack/designate-server";
import {
  canChangePrimaryZone,
  MAX_ZONE_DESCRIPTION,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
  type PrimaryZoneMutation,
} from "@/lib/openstack/designate-zone-input";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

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
}: {
  scope: Scope;
  zone?: DesignateZone;
}) {
  const [open, setOpen] = useState(false);

  return (
    <DesignateZoneEditorDialog
      scope={scope}
      zone={zone}
      open={open}
      onOpenChange={setOpen}
      trigger={
        zone ? (
          <EditActionButton
            label="Edit DNS zone"
            disabled={!canChangePrimaryZone(zone, "update")}
          />
        ) : (
          <Button>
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
  trigger,
}: {
  scope: Scope;
  zone?: DesignateZone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactNode;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const formId = useId();
  const [initial, setInitial] = useState(() => zoneFormFields(zone));
  const [form, setForm] = useState(initial);
  const [version, setVersion] = useState(zone?.version);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const edit = Boolean(zone);
  const title = edit ? "Edit zone" : "Create primary zone";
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
      setError(undefined);
    }
    onOpenChange(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !editable || (edit && !dirty)) return;
    const ttl = form.ttl === "" ? undefined : Number(form.ttl);
    const input: PrimaryZoneMutation = zone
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
      : { operation: "create", fields: { ...form, ttl } };
    startTransition(async () => {
      try {
        const result = await mutateDesignatePrimaryZoneAction(scope, input);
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
        onOpenChange(false);
        const key = [scope.regionId, scope.projectId, "designate", "zones"];
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
        void queryClient.invalidateQueries({
          queryKey: globalSearchIndexKey(scope.regionId, scope.projectId),
          exact: true,
        });
        if (result.data) {
          router.push(resourceDetailHref("dns-zone", result.data.id));
        } else if (zone) {
          void queryClient.invalidateQueries({ queryKey: [...key, zone.id] });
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
        showCloseButton={!pending}
      >
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              {zone?.name ?? "Primary DNS zone in the active project."}
            </DialogDescription>
          </DialogHeader>
          {!edit && (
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
          )}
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
  const [deleteOpen, setDeleteOpen] = useState(false);
  const provisioning = zone.status === "PENDING";

  useEffect(() => {
    if (!provisioning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [router, provisioning]);

  if (zone.type !== "PRIMARY") return null;

  return (
    <div className="flex flex-wrap gap-2">
      <DesignateZoneEditor scope={scope} zone={zone} />
      <Button
        variant="outline"
        tone="danger"
        disabled={!canChangePrimaryZone(zone, "delete")}
        onClick={() => setDeleteOpen(true)}
      >
        <Trash2 /> Delete
      </Button>
      {deleteOpen && (
        <DesignateZoneDeleteDialog
          scope={scope}
          zone={zone}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => router.replace("/dns/zones")}
        />
      )}
    </div>
  );
}

export function DesignateZoneDeleteDialog({
  scope,
  zone,
  onClose,
  onDeleted,
}: {
  scope: Scope;
  zone: DesignateZone;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirmationId = useId();
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const canDelete =
    confirmation === zone.name && canChangePrimaryZone(zone, "delete");

  function confirmDelete() {
    if (pending || !canDelete) return;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await mutateDesignatePrimaryZoneAction(scope, {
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Delete DNS zone?"
      description={
        <>
          Delete{" "}
          <strong className="[overflow-wrap:anywhere]">{zone.name}</strong> and
          all of its recordsets? This cannot be undone.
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
