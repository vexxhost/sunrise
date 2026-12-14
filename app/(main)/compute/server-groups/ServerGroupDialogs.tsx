"use client";

import { useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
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
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import type { MutationScope } from "@/lib/mutations";
import {
  createNovaServerGroup,
  deleteNovaServerGroup,
  type NovaServerGroup,
} from "@/lib/openstack/nova-server-group-actions";
import {
  NOVA_SERVER_GROUP_HOST_LIMIT_MAX,
  NOVA_SERVER_GROUP_POLICIES,
  NOVA_SERVER_GROUP_POLICY_DESCRIPTIONS,
  NOVA_SERVER_GROUP_POLICY_LABELS,
  type NovaServerGroupPolicy,
} from "@/lib/openstack/nova-server-groups";
import {
  serverGroupQueryOptions,
  serverGroupsQueryOptions,
} from "@/hooks/queries/useNovaServerGroups";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";

export function CreateServerGroupDialog({
  getFocusFallback,
  scope,
}: {
  getFocusFallback: () => HTMLElement | null;
  scope: MutationScope;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [policy, setPolicy] =
    useState<NovaServerGroupPolicy>("soft-anti-affinity");
  const [hostLimit, setHostLimit] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const client = useQueryClient();
  const quota = useProjectQuotaImpact({
    ...scope,
    enabled: open,
    serviceId: "compute",
    requests: [{ metricId: "server_groups", requested: 1 }],
  });
  const maxServersPerHost =
    policy === "anti-affinity" && hostLimit ? Number(hostLimit) : undefined;
  const validLimit =
    maxServersPerHost === undefined ||
    (Number.isInteger(maxServersPerHost) &&
      maxServersPerHost >= 1 &&
      maxServersPerHost <= NOVA_SERVER_GROUP_HOST_LIMIT_MAX);
  const canCreate =
    name.trim().length > 0 && validLimit && !quota.issues.length;

  function close() {
    setOpen(false);
    setName("");
    setPolicy("soft-anti-affinity");
    setHostLimit("");
    setError(undefined);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button ref={triggerRef}>
          <Plus /> Create server group
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!pending}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Create server group</DialogTitle>
          <DialogDescription>
            Set a placement policy for instances launched into this group.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canCreate || pending) return;
            startTransition(async () => {
              setError(undefined);
              const result = await createNovaServerGroup(scope, {
                name,
                policy,
                maxServersPerHost,
              });
              if (!result.ok) {
                setError(result.error.message);
                return;
              }
              await Promise.all([
                client.invalidateQueries({
                  queryKey: serverGroupsQueryOptions(scope).queryKey,
                }),
                client.invalidateQueries({
                  queryKey: [
                    scope.regionId,
                    scope.projectId,
                    "project-quotas",
                    "compute",
                  ],
                }),
              ]);
              close();
            });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="server-group-name">Name</Label>
            <Input
              id="server-group-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={255}
              required
              disabled={pending}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="server-group-policy">Placement policy</Label>
            <Select
              value={policy}
              onValueChange={(value) =>
                setPolicy(value as NovaServerGroupPolicy)
              }
              disabled={pending}
            >
              <SelectTrigger
                id="server-group-policy"
                aria-describedby="server-group-policy-description"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NOVA_SERVER_GROUP_POLICIES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {NOVA_SERVER_GROUP_POLICY_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p
              id="server-group-policy-description"
              className="text-sm text-muted-foreground"
            >
              {NOVA_SERVER_GROUP_POLICY_DESCRIPTIONS[policy]}
            </p>
          </div>
          {policy === "anti-affinity" ? (
            <div className="space-y-1.5">
              <Label htmlFor="server-group-host-limit">
                Maximum members per host
              </Label>
              <Input
                id="server-group-host-limit"
                type="number"
                min={1}
                max={NOVA_SERVER_GROUP_HOST_LIMIT_MAX}
                step={1}
                placeholder="1"
                value={hostLimit}
                onChange={(event) => setHostLimit(event.target.value)}
                disabled={pending}
                aria-invalid={!validLimit}
              />
            </div>
          ) : null}
          <QuotaImpactPreview
            impacts={quota.impacts}
            loading={quota.loading}
            unavailableMessage={quota.unavailableMessage}
          />
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canCreate} loading={pending}>
              Create server group
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteServerGroupDialog({
  scope,
  group,
  onClose,
  onCloseAutoFocus,
  onDeleted,
}: {
  scope: MutationScope;
  group: NovaServerGroup;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onDeleted?: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const client = useQueryClient();

  return (
    <MutationConfirmationDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Delete server group?"
      description="Instances are not deleted. Future scheduling will no longer use this group's placement policy."
      confirmLabel="Delete server group"
      pendingLabel="Deleting"
      confirmDisabled={confirmation !== group.name}
      pending={pending}
      error={error}
      variant="destructive"
      onConfirm={() => {
        if (confirmation !== group.name || pending) return;
        startTransition(async () => {
          setError(undefined);
          const result = await deleteNovaServerGroup(scope, {
            id: group.id,
            confirmation,
          });
          if (!result.ok) {
            setError(result.error.message);
            return;
          }
          await Promise.all([
            client.invalidateQueries({
              queryKey: serverGroupQueryOptions(scope, group.id).queryKey,
              refetchType: "none",
            }),
            client.invalidateQueries({
              queryKey: serverGroupsQueryOptions(scope).queryKey,
              exact: true,
            }),
            client.invalidateQueries({
              queryKey: [
                scope.regionId,
                scope.projectId,
                "project-quotas",
                "compute",
              ],
            }),
          ]);
          onDeleted?.();
          onClose();
        });
      }}
    >
      <div className="min-w-0 space-y-2">
        <Label htmlFor="delete-server-group-name">
          Enter the server group name to confirm
        </Label>
        <p className="break-all font-medium">{group.name}</p>
        <Input
          id="delete-server-group-name"
          autoComplete="off"
          disabled={pending}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </div>
    </MutationConfirmationDialog>
  );
}
