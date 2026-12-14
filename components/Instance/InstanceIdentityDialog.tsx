"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { instanceConfigurationQueryOptions } from "@/components/Instance/InstanceConfigurationFields";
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
import {
  novaHostname,
  novaHostnameNeedsFqdnVersion,
} from "@/lib/openstack/nova-hostname";
import {
  couldBeUnconfirmedNovaWrite,
  unconfirmedNovaIdentityMessage,
} from "@/lib/openstack/nova-mutation-outcome";
import type { Server } from "@/types/openstack";

export function InstanceIdentityDialog({
  server,
  regionId,
  projectId,
  reloadReason,
  onClose,
  onCloseAutoFocus,
  onReloadRequired,
  onReload,
  onSaved,
}: {
  server: Server;
  regionId: string;
  projectId: string;
  reloadReason?: string;
  onClose: () => void;
  onCloseAutoFocus: React.ComponentProps<
    typeof DialogContent
  >["onCloseAutoFocus"];
  onReloadRequired: (reason: string) => void;
  onReload: () => Promise<void>;
  onSaved: (identity: InstanceIdentity) => void;
}) {
  const fieldId = useId();
  const [expected] = useState<InstanceIdentity>(() => ({
    name: server.name,
    description: server.description ?? null,
  }));
  const [name, setName] = useState(expected.name);
  const [description, setDescription] = useState(expected.description ?? "");
  const [hostnameDraft, setHostnameDraft] = useState<{
    original: string;
    value: string;
  }>();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const reloadRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (reloadReason && !pending) reloadRef.current?.focus();
  }, [reloadReason, pending]);
  const configurationQuery = useQuery(
    instanceConfigurationQueryOptions({ regionId, projectId }, server.id),
  );
  const configuration = configurationQuery.data?.ok
    ? configurationQuery.data.data
    : undefined;
  const currentHostname =
    configuration?.status === "available" ? configuration.hostname : undefined;
  const parsedHostname = hostnameDraft
    ? novaHostname.safeParse(hostnameDraft.value)
    : null;
  const hostnameChange =
    hostnameDraft !== undefined &&
    hostnameDraft.original !== hostnameDraft.value.trim();
  const hostnameError =
    !hostnameChange || !parsedHostname
      ? undefined
      : !parsedHostname.success
        ? parsedHostname.error.issues[0]?.message
        : novaHostnameNeedsFqdnVersion(parsedHostname.data) &&
            configuration?.status === "available" &&
            !configuration.qualifiedHostnamesSupported
          ? "This cloud requires a short hostname of 2 to 63 characters."
          : !currentHostname
            ? "The current hostname could not be verified."
            : undefined;
  const hostnameHint = currentHostname
    ? "Updates Nova metadata. The guest OS, existing config drive, and DNS may not change."
    : configurationQuery.isPending
      ? "Loading hostname..."
      : configuration?.status === "unsupported"
        ? "Hostname edits are not supported by this cloud."
        : configuration?.status === "available"
          ? "Nova did not report the hostname."
          : "Could not read the hostname.";
  const hostnameLoadFailed =
    !configurationQuery.isPending &&
    !configuration &&
    (configurationQuery.data?.ok !== false ||
      configurationQuery.data.error.retryable !== false);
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
    ...(hostnameChange && parsedHostname?.success && !hostnameError
      ? { hostname: parsedHostname.data }
      : {}),
  };
  const canSave =
    !reloadReason &&
    parsedName.success &&
    parsedDescription.success &&
    !hostnameError &&
    Object.keys(changes).length > 0;

  const close = () => {
    if (!pending && !inFlight.current) onClose();
  };
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || pending || inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await updateInstanceIdentityAction(
          { regionId, projectId },
          server.id,
          {
            expected: {
              ...expected,
              ...(changes.hostname !== undefined
                ? { hostname: hostnameDraft?.original }
                : {}),
            },
            changes,
          },
        );
        if (result.ok) {
          onSaved(result.data);
        } else if (
          result.error.code === "conflict" ||
          couldBeUnconfirmedNovaWrite(result.error)
        ) {
          onReloadRequired(result.error.message);
        } else {
          setError(result.error.message);
        }
      } catch {
        onReloadRequired(unconfirmedNovaIdentityMessage);
      } finally {
        inFlight.current = false;
      }
    });
  };
  const reload = () => {
    if (!reloadReason || pending || inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        await onReload();
      } catch {
        setError("Could not reload the instance details. Try again.");
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form className="space-y-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Edit instance details</DialogTitle>
            <DialogDescription className="sr-only">
              Change the display name, description, or hostname stored in Nova
              metadata.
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
              readOnly={Boolean(reloadReason)}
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
              readOnly={Boolean(reloadReason)}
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
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-hostname`}>Instance hostname</Label>
            <Input
              id={`${fieldId}-hostname`}
              autoCapitalize="none"
              spellCheck={false}
              value={hostnameDraft?.value ?? currentHostname ?? ""}
              onChange={(event) => {
                if (!currentHostname) return;
                const value = event.target.value;
                setHostnameDraft((previous) => ({
                  original: previous?.original ?? currentHostname,
                  value,
                }));
              }}
              disabled={pending || !currentHostname}
              readOnly={Boolean(reloadReason)}
              aria-invalid={Boolean(hostnameError)}
              aria-describedby={`${fieldId}-hostname-hint`}
            />
            <div className="flex items-center gap-1">
              <p
                id={`${fieldId}-hostname-hint`}
                className={
                  hostnameError
                    ? "text-sm text-destructive"
                    : "text-sm text-muted-foreground"
                }
              >
                {hostnameError ?? hostnameHint}
              </p>
              {hostnameLoadFailed && !reloadReason ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Retry hostname lookup"
                  title="Retry hostname lookup"
                  disabled={pending}
                  loading={configurationQuery.isFetching}
                  onClick={() => void configurationQuery.refetch()}
                >
                  <RefreshCw />
                </Button>
              ) : null}
            </div>
          </div>
          {reloadReason ? (
            <MutationAlert variant="warning">{reloadReason}</MutationAlert>
          ) : null}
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
            {reloadReason ? (
              <Button
                ref={reloadRef}
                type="button"
                onClick={reload}
                loading={pending}
              >
                <RefreshCw />
                Reload and close
              </Button>
            ) : (
              <Button type="submit" disabled={!canSave} loading={pending}>
                Save changes
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
