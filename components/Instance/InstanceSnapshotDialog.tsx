"use client";

import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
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
import {
  createInstanceSnapshotAction,
  getInstanceSnapshotStatusAction,
} from "@/lib/openstack/nova-instance-snapshot-actions";
import {
  instanceSnapshotBlocker,
  instanceSnapshotProgress,
  novaSnapshotName,
} from "@/lib/openstack/nova-instance-snapshot";
import { NOVA_INSTANCE_IDENTITY_LIMIT } from "@/lib/openstack/nova-instance-identity";
import type { Server } from "@/types/openstack";

const noConfirmation =
  "Nova did not confirm the snapshot request. Check Images before submitting it again.";
const automaticCheckLimitMs = 10 * 60_000;

export function InstanceSnapshotDialog({
  server,
  projectId,
  regionId,
  open,
  onOpenChange,
  onRequested,
}: {
  server: Server;
  projectId: string;
  regionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRequested: () => void;
}) {
  const fieldId = useId();
  const [name, setName] = useState("");
  const [snapshot, setSnapshot] = useState<{
    imageId: string;
    name: string;
    startedAt: number;
  }>();
  const [error, setError] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const scope = { projectId, regionId };
  const blocker = instanceSnapshotBlocker(server);
  const parsedName = novaSnapshotName.safeParse(name);
  const statusQuery = useQuery({
    queryKey: [
      regionId,
      projectId,
      "instance-snapshot-status",
      snapshot?.imageId,
    ],
    queryFn: () => getInstanceSnapshotStatusAction(scope, snapshot!.imageId),
    enabled: open && Boolean(snapshot),
    retry: false,
    refetchInterval: ({ state }) =>
      snapshot &&
      state.status === "success" &&
      state.data?.ok &&
      instanceSnapshotProgress(state.data.data) === "pending" &&
      state.dataUpdatedAt - snapshot.startedAt < automaticCheckLimitMs
        ? 5_000
        : false,
    refetchOnWindowFocus: false,
  });
  const status = statusQuery.data?.ok ? statusQuery.data.data : undefined;
  const progress = status ? instanceSnapshotProgress(status) : undefined;
  const pollingPaused = Boolean(
    snapshot &&
    progress === "pending" &&
    statusQuery.dataUpdatedAt - snapshot.startedAt >= automaticCheckLimitMs,
  );
  const imageHref =
    snapshot && status && status !== "deleted"
      ? `/compute/images/${snapshot.imageId}`
      : null;
  const statusError = statusQuery.isError
    ? "The snapshot status could not be loaded."
    : statusQuery.data && !statusQuery.data.ok
      ? statusQuery.data.error.message
      : undefined;
  const canSubmit = !snapshot && !blocker && !unconfirmed && parsedName.success;
  const close = () => {
    if (!inFlight.current) onOpenChange(false);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || inFlight.current) return;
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
          setUnconfirmed(
            !result.error.retryable &&
              ["network-error", "invalid-response", "service-error"].includes(
                result.error.code,
              ),
          );
          setError(result.error.message);
          return;
        }
        setSnapshot({
          imageId: result.data.imageId,
          name: parsedName.data,
          startedAt: Date.now(),
        });
        setName("");
        onRequested();
      } catch {
        setUnconfirmed(true);
        setError(noConfirmation);
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent>
        {snapshot ? (
          <>
            <DialogHeader>
              <DialogTitle>Instance snapshot</DialogTitle>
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
                Snapshot image is {status?.replaceAll("_", " ")}.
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
            <DialogFooter>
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
              <DialogTitle>Create instance snapshot</DialogTitle>
              <DialogDescription>
                {blocker ??
                  "Create a private image from the instance's boot disk. Memory and attached volumes are not captured."}
              </DialogDescription>
            </DialogHeader>
            {!blocker && !unconfirmed ? (
              <div className="space-y-1.5">
                <Label htmlFor={fieldId}>Snapshot name</Label>
                <Input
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
            {error ? <MutationAlert>{error}</MutationAlert> : null}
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
                <Link className={buttonVariants()} href="/compute/images">
                  View images
                </Link>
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
