"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, RefreshCw } from "lucide-react";
import { InstanceActivityLink } from "@/components/Instance/InstanceActivityLink";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { instanceSnapshotStatusQueryOptions } from "@/hooks/queries/useInstanceSnapshotStatus";
import { createInstanceSnapshotAction } from "@/lib/openstack/nova-instance-snapshot-actions";
import {
  instanceSnapshotBlocker,
  instanceSnapshotProgress,
  novaSnapshotName,
  unconfirmedInstanceSnapshotMessage,
  unconfirmedVolumeBackedSnapshotMessage,
} from "@/lib/openstack/nova-instance-snapshot";
import { NOVA_INSTANCE_IDENTITY_LIMIT } from "@/lib/openstack/nova-instance-identity";
import { couldBeUnconfirmedNovaWrite } from "@/lib/openstack/nova-mutation-outcome";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { Server } from "@/types/openstack";

export function InstanceSnapshotDialog({
  server,
  projectId,
  regionId,
  open,
  onCloseAutoFocus,
  onOpenChange,
  onRequested,
}: {
  server: Server;
  projectId: string;
  regionId: string;
  open: boolean;
  onCloseAutoFocus: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  onRequested: () => void;
}) {
  const fieldId = useId();
  const { messages, registerOperation } = useOperations();
  const [name, setName] = useState("");
  const [snapshot, setSnapshot] = useState<{
    imageId: string;
    bootVolumeId: string | null;
    name: string;
    requestId?: string;
  }>();
  const [error, setError] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState<{ requestId?: string }>();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const scope = { projectId, regionId };
  const blocker = instanceSnapshotBlocker(server);
  const volumeBacked = server.image === "";
  const parsedName = novaSnapshotName.safeParse(name);
  const statusQuery = useQuery({
    ...instanceSnapshotStatusQueryOptions(
      scope,
      snapshot?.imageId,
      snapshot?.bootVolumeId ?? null,
    ),
    enabled: open && Boolean(snapshot),
  });
  const status = statusQuery.data?.ok ? statusQuery.data.data : undefined;
  const progress = status
    ? instanceSnapshotProgress(status, Boolean(snapshot?.bootVolumeId))
    : undefined;
  const bootSnapshot = status?.bootSnapshot;
  const verifiedBootSnapshot =
    bootSnapshot && "id" in bootSnapshot ? bootSnapshot : undefined;
  const operation = messages.find(
    (message) =>
      message.kind === "instance-snapshot-create" &&
      message.resourceId === snapshot?.imageId,
  );
  const pollingPaused =
    progress === "pending" && operation?.state === "unverified";
  const imageHref =
    snapshot && status && status.imageStatus !== "deleted"
      ? resourceDetailHref("image", snapshot.imageId)
      : null;
  const statusError = statusQuery.isError
    ? "The snapshot status could not be loaded."
    : statusQuery.data && !statusQuery.data.ok
      ? statusQuery.data.error.message
      : bootSnapshot && "issue" in bootSnapshot
        ? bootSnapshot.issue
        : progress === "unverified"
          ? "The boot volume snapshot could not be verified."
          : undefined;
  const canSubmit = !snapshot && !blocker && !unconfirmed && parsedName.success;
  const submitting = pending && !snapshot && !unconfirmed;

  useEffect(() => {
    if (!open || submitting) return;
    (nameRef.current ?? titleRef.current)?.focus({ preventScroll: true });
  }, [open, submitting, snapshot, blocker, unconfirmed]);

  const close = () => {
    if (submitting || inFlight.current) return;
    if (!snapshot && !unconfirmed) {
      setName("");
      setError(undefined);
    }
    onOpenChange(false);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !canSubmit || inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await createInstanceSnapshotAction(
          scope,
          server.id,
          parsedName.data,
        );
        if (!result.ok) {
          if (couldBeUnconfirmedNovaWrite(result.error))
            setUnconfirmed({ requestId: result.error.requestId });
          setError(result.error.message);
          return;
        }
        setSnapshot({
          ...result.data,
          name: parsedName.data,
          requestId: result.requestId,
        });
        if (result.scope.regionId) {
          registerOperation({
            kind: "instance-snapshot-create",
            resourceId: result.data.imageId,
            instanceId: server.id,
            bootVolumeId: result.data.bootVolumeId,
            name: parsedName.data,
            scope: {
              regionId: result.scope.regionId,
              projectId: result.scope.projectId,
            },
            requestId: result.requestId,
          });
        }
        setName("");
        onRequested();
      } catch {
        setUnconfirmed({});
        setError(
          volumeBacked
            ? unconfirmedVolumeBackedSnapshotMessage
            : unconfirmedInstanceSnapshotMessage,
        );
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!submitting}
      >
        {snapshot ? (
          <>
            <DialogHeader>
              <DialogTitle ref={titleRef} tabIndex={-1}>
                Instance snapshot
              </DialogTitle>
              <DialogDescription className="break-all">
                {snapshot.name}
              </DialogDescription>
            </DialogHeader>
            {statusError ? (
              <MutationAlert title="Snapshot status unavailable">
                {statusError}
              </MutationAlert>
            ) : progress === "ready" ? (
              <MutationAlert variant="success">Snapshot ready.</MutationAlert>
            ) : progress === "unavailable" ? (
              <MutationAlert variant="warning">
                {verifiedBootSnapshot
                  ? `Boot volume snapshot is ${verifiedBootSnapshot.status.replaceAll("_", " ")}.`
                  : `Snapshot image is ${status?.imageStatus.replaceAll("_", " ")}.`}
              </MutationAlert>
            ) : pollingPaused ? (
              <MutationAlert variant="info">
                Snapshot is still pending. Automatic checks have paused.
              </MutationAlert>
            ) : (
              <div role="status">
                <ProgressStatusBadge
                  label={
                    progress === "pending"
                      ? "Creating snapshot"
                      : "Checking snapshot status"
                  }
                />
              </div>
            )}
            {statusError || pollingPaused || progress === "unavailable" ? (
              <InstanceActivityLink instanceId={server.id} scope={scope} requestId={snapshot.requestId} />
            ) : null}
            {snapshot.bootVolumeId ? (
              <div className="space-y-2 text-sm">
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">Snapshot image</dt>
                  <dd className="capitalize">
                    {status?.imageStatus.replaceAll("_", " ") ?? "Checking"}
                  </dd>
                  <dt className="text-muted-foreground">
                    {verifiedBootSnapshot ? (
                      <Link
                        className="text-foreground underline underline-offset-4"
                        href={resourceDetailHref(
                          "instance-snapshot",
                          verifiedBootSnapshot.id,
                        )}
                      >
                        Boot volume snapshot
                      </Link>
                    ) : (
                      "Boot volume snapshot"
                    )}
                  </dt>
                  <dd className="capitalize">
                    {verifiedBootSnapshot?.status.replaceAll("_", " ") ??
                      (statusError || progress === "unavailable"
                        ? "Unverified"
                        : "Checking")}
                  </dd>
                </dl>
                <p className="text-muted-foreground">
                  Deleting the image does not delete the boot volume snapshot.
                </p>
              </div>
            ) : null}
            <DialogFooter className="sm:flex-wrap">
              <Button type="button" variant="outline" onClick={close}>
                Close
              </Button>
              {progress === "ready" || progress === "unavailable" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSnapshot(undefined)}
                >
                  Create another
                </Button>
              ) : null}
              {statusError || pollingPaused ? (
                <Button
                  type="button"
                  variant="outline"
                  loading={statusQuery.isFetching}
                  onClick={() => void statusQuery.refetch()}
                >
                  <RefreshCw className="size-4" /> Check status
                </Button>
              ) : null}
              <Link
                className={buttonVariants()}
                href={imageHref ?? "/compute/images"}
              >
                {imageHref ? "View image" : "View images"}
              </Link>
            </DialogFooter>
          </>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle ref={titleRef} tabIndex={-1}>
                {unconfirmed
                  ? "Snapshot request unconfirmed"
                  : "Create instance snapshot"}
              </DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {unconfirmed
                  ? name
                  : (blocker ??
                    (volumeBacked
                      ? "Create a boot volume snapshot and a private image that points to it. The image does not contain disk data."
                      : "Create a private image from the instance's boot disk. Memory and attached volumes are not captured."))}
              </DialogDescription>
            </DialogHeader>
            {!blocker && !unconfirmed ? (
              <div className="space-y-1.5">
                <Label htmlFor={fieldId}>Snapshot name</Label>
                <Input
                  ref={nameRef}
                  id={fieldId}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={NOVA_INSTANCE_IDENTITY_LIMIT}
                  disabled={pending}
                  required
                  aria-invalid={Boolean(name) && !parsedName.success}
                  aria-describedby={
                    name && !parsedName.success ? `${fieldId}-error` : undefined
                  }
                />
                {name && !parsedName.success ? (
                  <p
                    id={`${fieldId}-error`}
                    className="text-sm text-destructive"
                  >
                    {parsedName.error.issues[0]?.message}
                  </p>
                ) : null}
              </div>
            ) : null}
            {error ? (
              <MutationAlert variant={unconfirmed ? "warning" : "error"}>
                <p>{error}</p>
                {unconfirmed ? (
                  <InstanceActivityLink
                    className="mt-2"
                    instanceId={server.id}
                    scope={scope}
                    requestId={unconfirmed.requestId}
                  />
                ) : null}
              </MutationAlert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={close}
              >
                {blocker || unconfirmed ? "Close" : "Cancel"}
              </Button>
              {unconfirmed ? (
                <>
                  {volumeBacked ? (
                    <Link
                      className={buttonVariants({ variant: "outline" })}
                      href="/compute/snapshots"
                    >
                      View volume snapshots
                    </Link>
                  ) : null}
                  <Link className={buttonVariants()} href="/compute/images">
                    View images
                  </Link>
                </>
              ) : null}
              {!blocker && !unconfirmed ? (
                <Button type="submit" disabled={!canSubmit} loading={pending}>
                  <Camera className="size-4" /> Create snapshot
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
