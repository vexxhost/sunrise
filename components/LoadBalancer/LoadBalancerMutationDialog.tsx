"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";

import {
  OctaviaTagsEditor,
  octaviaTagDraft,
  octaviaTagsFromDrafts,
  type OctaviaTagDraft,
} from "@/components/LoadBalancer/OctaviaTags";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import {
  deleteLoadBalancerAction,
  updateLoadBalancerAction,
} from "@/lib/openstack/octavia-actions";
import { getOctaviaLoadBalancerDeleteStatus } from "@/lib/openstack/octavia-load-balancer-status-actions";
import { isOctaviaProvisioning } from "@/lib/openstack/octavia";
import {
  sameOctaviaTags,
  validateOctaviaTags,
} from "@/lib/openstack/octavia-tags";
import {
  couldBeUnconfirmedOpenStackWrite,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { OctaviaLoadBalancer } from "@/types/openstack";

export type LoadBalancerMutationKind = "delete" | "edit";

export function LoadBalancerMutationDialog({
  action,
  blockReason,
  loadBalancer,
  onBlockChange,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
  tagSupport,
}: {
  action: LoadBalancerMutationKind;
  blockReason?: string;
  loadBalancer: OctaviaLoadBalancer;
  onBlockChange: (reason: string | undefined) => void;
  onCloseAutoFocus: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onComplete: (deleted: boolean) => Promise<void> | void;
  onOpenChange: () => void;
  scope: MutationScope;
  tagSupport: OpenStackFeatureSupport;
}) {
  const { registerOperation } = useOperations();
  const [initial] = useState(() => ({ loadBalancer, scope }));
  const original = initial.loadBalancer;
  const originalTags = Array.isArray(original.tags) ? original.tags : undefined;
  const [name, setName] = useState(original.name);
  const [description, setDescription] = useState(original.description ?? "");
  const [adminStateUp, setAdminStateUp] = useState(original.admin_state_up);
  const [tags, setTags] = useState<OctaviaTagDraft[]>(() =>
    (originalTags ?? []).map(octaviaTagDraft),
  );
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const deletionNoticeRef = useRef<HTMLSpanElement>(null);
  const blocked = Boolean(blockReason);
  useEffect(() => {
    if (blocked && !pending)
      (reloadRef.current ?? deletionNoticeRef.current)?.focus();
  }, [blocked, pending]);
  const tagUpdatesAvailable =
    tagSupport.status !== "unsupported" && originalTags !== undefined;
  const submittedTags = octaviaTagsFromDrafts(tags);
  const tagsChanged =
    tagUpdatesAvailable && !sameOctaviaTags(originalTags, submittedTags);
  const detailsChanged =
    name !== original.name ||
    description !== (original.description ?? "") ||
    adminStateUp !== original.admin_state_up;
  const dependencyCount =
    (loadBalancer.listeners?.length ?? 0) + (loadBalancer.pools?.length ?? 0);
  const confirmationLabel = loadBalancer.name || loadBalancer.id;
  const canEdit =
    !blocked &&
    !isOctaviaProvisioning(loadBalancer) &&
    (detailsChanged || tagsChanged);
  const canDelete =
    !blocked &&
    !isOctaviaProvisioning(loadBalancer) &&
    dependencyCount === 0 &&
    confirmation === confirmationLabel;

  const close = () => {
    if (pending || inFlight.current) return;
    setError(null);
    onOpenChange();
  };

  const run = (
    operation: () => Promise<MutationResult<unknown>>,
    deleted: boolean,
  ) => {
    if (pending || inFlight.current || (deleted ? !canDelete : !canEdit))
      return;
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const result = await operation().catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
        ) {
          onBlockChange(
            deleted
              ? "Octavia did not confirm the deletion request. Check the deletion status before continuing."
              : "Octavia did not confirm the update. Reload the current load balancer before editing again.",
          );
          return;
        }
        if (!result.ok) {
          if (!deleted && result.error.code === "conflict") {
            onBlockChange(result.error.message);
          } else {
            setError(result.error.message);
          }
          return;
        }
        await Promise.resolve(onComplete(deleted)).catch(() => undefined);
        onOpenChange();
      } finally {
        inFlight.current = false;
      }
    });
  };

  const check = () => {
    if (!blocked || pending || inFlight.current) return;
    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      try {
        if (action === "delete") {
          const result = await getOctaviaLoadBalancerDeleteStatus(
            initial.scope,
            original.id,
          );
          if (!result.ok || result.data !== "succeeded") {
            setError(
              !result.ok
                ? result.error.message
                : "The load balancer has not been confirmed deleted.",
            );
            return;
          }
        }
        await onComplete(action === "delete");
        onBlockChange(undefined);
        onOpenChange();
      } catch {
        setError("Could not reload the load balancer. Try again.");
      } finally {
        inFlight.current = false;
      }
    });
  };

  const remove = async () => {
    const result = await deleteLoadBalancerAction(initial.scope, original.id);
    if (result.ok && result.status === "success" && result.scope.regionId) {
      registerOperation({
        kind: "load-balancer-delete",
        resourceId: original.id,
        name: confirmationLabel,
        requestId: result.requestId,
        scope: {
          projectId: result.scope.projectId,
          regionId: result.scope.regionId,
        },
      });
    }
    return result;
  };

  if (action === "delete") {
    return (
      <MutationConfirmationDialog
        confirmDisabled={!blocked && !canDelete}
        confirmLabel={
          blocked ? "Check deletion status" : "Delete load balancer"
        }
        description={
          blocked ? (
            <span ref={deletionNoticeRef} tabIndex={-1}>
              {blockReason}
            </span>
          ) : (
            "This permanently removes the load balancer. Listener and pool topology must be removed first."
          )
        }
        error={error}
        onConfirm={blocked ? check : () => run(remove, true)}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={(open) => !open && close()}
        open
        pending={pending}
        pendingLabel={
          blocked ? "Checking deletion status" : "Deleting load balancer"
        }
        title={
          blocked ? "Deletion request unconfirmed" : "Delete load balancer?"
        }
        variant={blocked ? "default" : "destructive"}
      >
        {!blocked ? (
          <div className="space-y-3">
            {dependencyCount > 0 ? (
              <MutationAlert variant="warning" title="Topology still attached">
                Remove the {loadBalancer.listeners?.length ?? 0} listener(s) and{" "}
                {loadBalancer.pools?.length ?? 0} pool(s) before deleting this
                load balancer.
              </MutationAlert>
            ) : null}
            <div className="space-y-1.5">
              <Label
                className="block leading-normal wrap-anywhere"
                htmlFor="delete-load-balancer-confirmation"
              >
                Type <span className="font-mono">{confirmationLabel}</span> to
                confirm
              </Label>
              <Input
                autoComplete="off"
                disabled={pending || dependencyCount > 0}
                id="delete-load-balancer-confirmation"
                onChange={(event) => setConfirmation(event.target.value)}
                value={confirmation}
              />
            </div>
          </div>
        ) : null}
      </MutationConfirmationDialog>
    );
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || pending || inFlight.current) return;

    const parsedTags = tagsChanged ? validateOctaviaTags(submittedTags) : null;
    if (parsedTags && !parsedTags.ok) {
      setError(parsedTags.error);
      return;
    }

    run(
      () =>
        updateLoadBalancerAction(initial.scope, original.id, {
          name,
          description,
          adminStateUp,
          ...(parsedTags ? { tags: parsedTags.tags } : {}),
          source: {
            name: original.name,
            description: original.description ?? "",
            adminStateUp: original.admin_state_up,
            ...(parsedTags ? { tags: originalTags } : {}),
          },
        }),
      false,
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Edit load balancer</DialogTitle>
            <DialogDescription>
              Change the display properties and administrative state.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="edit-load-balancer-name">Name</Label>
            <Input
              autoFocus
              disabled={pending}
              readOnly={blocked}
              id="edit-load-balancer-name"
              maxLength={255}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-load-balancer-description">Description</Label>
            <Textarea
              disabled={pending}
              readOnly={blocked}
              id="edit-load-balancer-description"
              maxLength={255}
              onChange={(event) => setDescription(event.target.value)}
              value={description}
            />
          </div>
          <div className="flex items-start gap-3 rounded-md border p-3">
            <Checkbox
              checked={adminStateUp}
              disabled={pending || blocked}
              id="edit-load-balancer-admin-state"
              onCheckedChange={(value) => setAdminStateUp(value === true)}
            />
            <div className="space-y-0.5">
              <Label htmlFor="edit-load-balancer-admin-state">
                Admin state up
              </Label>
              <p className="text-xs text-muted-foreground">
                Allow the load balancer to handle traffic.
              </p>
            </div>
          </div>

          {tagUpdatesAvailable ? (
            <OctaviaTagsEditor
              disabled={pending || blocked}
              idPrefix="edit-load-balancer-tag"
              onChange={setTags}
              tags={tags}
            />
          ) : (
            <MutationAlert variant="info" title="Tags unavailable">
              {tagSupport.status === "unsupported"
                ? tagSupport.message
                : "Octavia did not return the existing tags. Refresh before editing them."}
            </MutationAlert>
          )}
          {blockReason ? (
            <MutationAlert variant="warning">{blockReason}</MutationAlert>
          ) : null}
          {error ? <MutationAlert>{error}</MutationAlert> : null}

          <DialogFooter>
            <Button
              disabled={pending}
              onClick={close}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            {blocked ? (
              <Button
                ref={reloadRef}
                loading={pending}
                onClick={check}
                type="button"
              >
                <RefreshCw />
                Reload and close
              </Button>
            ) : (
              <Button disabled={!canEdit} loading={pending} type="submit">
                Save changes
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
