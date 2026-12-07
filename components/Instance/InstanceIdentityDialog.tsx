"use client";

import { useId, useRef, useState, useTransition } from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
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
  instanceDescription,
  instanceDisplayName,
  NOVA_INSTANCE_IDENTITY_LIMIT,
  type InstanceIdentity,
} from "@/lib/openstack/nova-instance-identity";
import { updateInstanceIdentityAction } from "@/lib/openstack/nova-instance-identity-actions";
import type { Server } from "@/types/openstack";

export function InstanceIdentityDialog({
  server,
  regionId,
  projectId,
  onClose,
  onSaved,
}: {
  server: Server;
  regionId: string;
  projectId: string;
  onClose: () => void;
  onSaved: (identity: InstanceIdentity) => void;
}) {
  const fieldId = useId();
  const [expected] = useState<InstanceIdentity>(() => ({
    name: server.name,
    description: server.description ?? null,
  }));
  const [name, setName] = useState(expected.name);
  const [description, setDescription] = useState(expected.description ?? "");
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const parsedName = instanceDisplayName.safeParse(name);
  const parsedDescription = instanceDescription.safeParse(description);
  const changes = {
    ...(parsedName.success &&
    name !== expected.name &&
    parsedName.data !== expected.name
      ? { name: parsedName.data }
      : {}),
    ...(parsedDescription.success &&
    description !== (expected.description ?? "") &&
    parsedDescription.data !== (expected.description || null)
      ? { description: parsedDescription.data }
      : {}),
  };
  const canSave =
    !conflict &&
    parsedName.success &&
    parsedDescription.success &&
    Object.keys(changes).length > 0;

  const close = () => {
    if (!inFlight.current) onClose();
  };
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await updateInstanceIdentityAction(
          { regionId, projectId },
          server.id,
          { expected, changes },
        );
        if (!result.ok) {
          setConflict(result.error.code === "conflict");
          setError(result.error.message);
          return;
        }
        onSaved(result.data);
      } catch {
        setError("Instance details could not be saved. Try again.");
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <form className="space-y-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Edit instance details</DialogTitle>
            <DialogDescription className="sr-only">
              Change the display name or description without changing the guest
              hostname.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-name`}>Display name</Label>
            <Input
              id={`${fieldId}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={NOVA_INSTANCE_IDENTITY_LIMIT}
              disabled={pending}
              aria-invalid={name !== expected.name && !parsedName.success}
              aria-describedby={
                name !== expected.name && !parsedName.success
                  ? `${fieldId}-name-error`
                  : undefined
              }
            />
            {name !== expected.name && !parsedName.success ? (
              <p
                id={`${fieldId}-name-error`}
                className="text-sm text-destructive"
              >
                {parsedName.error.issues[0]?.message}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-description`}>Description</Label>
            <Input
              id={`${fieldId}-description`}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={NOVA_INSTANCE_IDENTITY_LIMIT}
              disabled={pending}
              aria-invalid={!parsedDescription.success}
              aria-describedby={
                !parsedDescription.success
                  ? `${fieldId}-description-error`
                  : undefined
              }
            />
            {!parsedDescription.success ? (
              <p
                id={`${fieldId}-description-error`}
                className="text-sm text-destructive"
              >
                {parsedDescription.error.issues[0]?.message}
              </p>
            ) : null}
          </div>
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
            <Button type="submit" disabled={!canSave} loading={pending}>
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
