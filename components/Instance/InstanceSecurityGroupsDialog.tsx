"use client";

import { useMemo, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { instanceNetworkCatalogQueryOptions } from "@/hooks/queries/useNetworks";
import { useInstanceInterfaces } from "@/hooks/queries/useInstanceInterfaces";
import {
  addServerSecurityGroupAction,
  removeServerSecurityGroupAction,
} from "@/lib/openstack/nova-actions";
import {
  normalizeMutationProjectId,
  type MutationError,
} from "@/lib/mutations";
import { planInstanceSecurityGroupChanges } from "@/lib/openstack/instance-security-group-plan";
import { canModifyServerAttachments } from "@/lib/openstack/server-lifecycle";
import type { SecurityGroup, Server } from "@/types/openstack";

interface InstanceSecurityGroupsDialogProps {
  onCloseAutoFocus: (event: Event) => void;
  onComplete: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projectId?: string;
  regionId?: string;
  server: Server;
}

export function InstanceSecurityGroupsDialog({
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  open,
  projectId,
  regionId,
  server,
}: InstanceSecurityGroupsDialogProps) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [unconfirmedIds, setUnconfirmedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const interfaces = useInstanceInterfaces(
    regionId,
    projectId,
    server.id,
    open,
  );
  const { ports } = interfaces;
  const groupsQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(
      regionId,
      projectId,
      "security-groups",
    ),
    enabled: open && Boolean(regionId && projectId),
  });
  const groups = useMemo(
    () =>
      (groupsQuery.isSuccess ? groupsQuery.data : [])
        .filter(
          (group) =>
            normalizeMutationProjectId(group.project_id) ===
            normalizeMutationProjectId(projectId),
        )
        .sort((left, right) => left.name.localeCompare(right.name)),
    [groupsQuery.data, groupsQuery.isSuccess, projectId],
  );
  const { rows, changes, unavailableIds } = useMemo(
    () => planInstanceSecurityGroupChanges(groups, ports, overrides),
    [groups, ports, overrides],
  );

  const reset = () => {
    setOverrides({});
    setUnconfirmedIds(new Set());
    setError(null);
  };
  const close = () => {
    if (pending) return;
    reset();
    onOpenChange(false);
  };

  const canModify = canModifyServerAttachments(server);
  const canApply =
    interfaces.complete &&
    !interfaces.fetching &&
    ports.length > 0 &&
    groupsQuery.isSuccess &&
    !groupsQuery.isFetching &&
    canModify;
  const canSubmit =
    canApply &&
    changes.length > 0 &&
    unavailableIds.size === 0 &&
    changes.every(({ group }) => !unconfirmedIds.has(group.id));

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !projectId || !regionId || !canSubmit) return;

    startTransition(async () => {
      setError(null);
      const scope = { projectId, regionId };
      const applied = new Set<string>();
      let failed: { group: SecurityGroup; error?: MutationError } | undefined;
      for (const { group, apply } of changes) {
        const change = apply
          ? addServerSecurityGroupAction
          : removeServerSecurityGroupAction;
        try {
          const result = await change(scope, server.id, {
            groupName: group.name,
          });
          if (!result.ok) {
            failed = { group, error: result.error };
            break;
          }
          applied.add(group.id);
        } catch {
          failed = { group };
          break;
        }
      }
      await onComplete();
      if (!failed) {
        reset();
        onOpenChange(false);
        return;
      }

      await groupsQuery.refetch();
      const { group, error } = failed;
      const status = error?.status;
      const rejected = status !== undefined && status >= 400 && status < 500;
      setOverrides((draft) =>
        Object.fromEntries(
          Object.entries(draft).filter(
            ([id]) => !applied.has(id) && (rejected || id !== group.id),
          ),
        ),
      );
      if (!rejected) setUnconfirmedIds((ids) => new Set([...ids, group.id]));
      const summary =
        applied.size === 0
          ? ""
          : applied.size === 1
            ? "1 change was applied. "
            : `${applied.size} changes were applied. `;
      setError(
        `${summary}${group.name || group.id}: ${
          rejected
            ? error?.message
            : "The change could not be confirmed. Review the current policy before changing this group again."
        }`,
      );
    });
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="min-w-0 space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Manage instance security groups</DialogTitle>
            <DialogDescription>
              Add or remove groups across every interface attached to this
              instance.
            </DialogDescription>
          </DialogHeader>

          {interfaces.failed || groupsQuery.isError ? (
            <MutationAlert>
              <p>
                {interfaces.failed
                  ? "Not all attached interfaces could be verified."
                  : "Security groups unavailable."}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                disabled={pending}
                loading={interfaces.fetching || groupsQuery.isFetching}
                onClick={() => {
                  if (interfaces.failed) void interfaces.refetch();
                  if (groupsQuery.isError) void groupsQuery.refetch();
                }}
              >
                <RefreshCw />
                Retry policy data
              </Button>
            </MutationAlert>
          ) : interfaces.loading || groupsQuery.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading instance policy...
            </p>
          ) : interfaces.complete && ports.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No interfaces attached.
            </p>
          ) : null}
          {interfaces.complete && ports.length > 0 ? (
            <MutationAlert variant="info" title="Server-wide policy">
              Security groups are enforced by Neutron ports. This action applies
              each change to all {ports.length} attached interfaces. Use the
              Networking tab to manage one exact port.
            </MutationAlert>
          ) : null}

          {interfaces.complete && ports.length > 0 && groupsQuery.isSuccess ? (
            <div className="max-h-72 min-w-0 space-y-2 overflow-y-auto rounded-md border p-3">
              {rows.map(
                ({
                  group,
                  count,
                  applied,
                  mixed,
                  duplicateName,
                  checked,
                  changed,
                }) => {
                  return (
                    <label
                      key={group.id}
                      className="flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={
                          pending ||
                          !canApply ||
                          mixed ||
                          duplicateName ||
                          unconfirmedIds.has(group.id)
                        }
                        onCheckedChange={(value) => {
                          const selected = value === true;
                          setOverrides((current) => {
                            const next = { ...current };
                            if (selected === applied) {
                              delete next[group.id];
                            } else {
                              next[group.id] = selected;
                            }
                            return next;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium [overflow-wrap:anywhere]">
                          {group.name || group.id}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {changed
                            ? checked
                              ? "Will be applied to every interface"
                              : "Will be removed from every interface"
                            : duplicateName
                              ? "Name is not unique; use port-specific policy"
                              : applied
                                ? "Applied to every interface"
                                : mixed
                                  ? `Applied to ${count} of ${ports.length} interfaces; use port-specific policy`
                                  : "Not applied"}
                        </span>
                      </span>
                    </label>
                  );
                },
              )}
              {groups.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  No project security groups are available.
                </p>
              ) : null}
            </div>
          ) : null}
          {!canModify ? (
            <MutationAlert variant="warning">
              This instance can no longer accept security group changes.
            </MutationAlert>
          ) : null}
          {canApply && unavailableIds.size > 0 ? (
            <MutationAlert variant="warning">
              <p>
                Some selections are no longer available for a server-wide
                change.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={pending}
                onClick={() =>
                  setOverrides((draft) =>
                    Object.fromEntries(
                      Object.entries(draft).filter(
                        ([id]) => !unavailableIds.has(id),
                      ),
                    ),
                  )
                }
              >
                Discard unavailable selections
              </Button>
            </MutationAlert>
          ) : null}

          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit} loading={pending}>
              {pending ? "Applying changes" : "Apply to all interfaces"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
