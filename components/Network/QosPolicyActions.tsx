"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { createQosPolicy, deleteQosPolicy } from "@/lib/openstack/neutron-qos-policy-actions";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function QosPolicyCreateAction({ scope }: { scope: NetworkSharingScope }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setName("");
    setDescription("");
    setError("");
  }

  function submit() {
    if (!name.trim() || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await createQosPolicy(scope, { name, description });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "qos_policy", result.data.id, "shared");
        router.push(resourceDetailHref("qos-policy", result.data.id));
      } catch {
        setError("Could not confirm policy creation. Refresh the list before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button type="button" onClick={() => show(true)}>
        <Plus /> Create QoS policy
      </Button>
      <Dialog open={open} onOpenChange={show}>
        <DialogContent showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>Create QoS policy</DialogTitle>
            <DialogDescription>A new policy is private, non-default, and has no rules.</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-name`}>Name</Label>
              <Input id={`${field}-name`} autoFocus required maxLength={255} value={name} disabled={pending}
                onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-description`}>Description</Label>
              <Textarea id={`${field}-description`} maxLength={255} value={description} disabled={pending}
                onChange={(event) => setDescription(event.target.value)} />
            </div>
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(false)}>Cancel</Button>
              <Button type="submit" disabled={!name.trim()} loading={pending}>Create QoS policy</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function QosPolicyDeleteAction({
  scope,
  policy,
}: {
  scope: NetworkSharingScope;
  policy: { id: string; name: string };
}) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const name = policy.name || policy.id;

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setConfirmation("");
    setError("");
  }

  function confirm() {
    if (confirmation !== name || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await deleteQosPolicy(scope, policy.id, confirmation);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "qos_policy", policy.id, "shared");
        router.replace("/networking/qos-policies");
      } catch {
        setError("Could not confirm deletion. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button type="button" variant="outline" tone="danger" onClick={() => show(true)}>
        <Trash2 /> Delete
      </Button>
      <MutationConfirmationDialog
        open={open}
        onOpenChange={show}
        onConfirm={confirm}
        title="Delete QoS policy?"
        description={<>This removes the policy, its rules, and its grants. Type <strong className="[overflow-wrap:anywhere]">{name}</strong> to confirm.</>}
        variant="destructive"
        confirmLabel="Delete QoS policy"
        confirmDisabled={confirmation !== name}
        pending={pending}
        error={error}
      >
        <div className="space-y-1.5">
          <Label htmlFor={field}>Policy name</Label>
          <Input id={field} disabled={pending} value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)} />
        </div>
      </MutationConfirmationDialog>
    </>
  );
}
