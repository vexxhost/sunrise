"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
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
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { refreshCinderTransferQueries } from "@/hooks/queries/useCinderTransfers";
import type { MutationScope } from "@/lib/mutations";
import { createCinderTransfer } from "@/lib/openstack/cinder-transfer-actions";
import { MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { classifyMutationSubmission } from "@/lib/openstack/mutation-submission";
import { volumeTransfersHref } from "@/lib/resource-detail-paths";

export function VolumeTransferRequest({
  scope,
  volume,
  eligible,
}: {
  scope: MutationScope;
  volume: { id: string; name: string };
  eligible: boolean;
}) {
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById("volume-detail-heading"),
  );
  const resultRef = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [includeSnapshots, setIncludeSnapshots] = useState(false);
  const [credentials, setCredentials] = useState<{
    id: string;
    authKey: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (open && (credentials || unconfirmed) && !pending)
      resultRef.current?.focus();
  }, [open, credentials, pending, unconfirmed]);

  function close() {
    if (inFlight.current) return;
    setOpen(false);
    setName("");
    setIncludeSnapshots(false);
    setCredentials(null);
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !eligible || created || unconfirmed) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const [response] = await Promise.allSettled([
          createCinderTransfer(scope, {
            volumeId: volume.id,
            name,
            includeSnapshots,
          }),
        ]);
        const submission = classifyMutationSubmission(response, scope);
        if (submission.state === "rejected") {
          setError(submission.message);
          return;
        }
        if (submission.state === "accepted") {
          setCreated(true);
          setCredentials(submission.result.data);
        } else setUnconfirmed(true);
        void refreshCinderTransferQueries(queryClient, scope, volume.id);
      } finally {
        inFlight.current = false;
      }
    });
  }

  const completed = Boolean(credentials || unconfirmed);
  const triggerLabel = unconfirmed
    ? "Review volume transfer"
    : "Create volume transfer";
  return (
    <>
      {(eligible && !created) || unconfirmed ? (
        <Button
          variant="outline"
          size="icon-lg"
          className="sm:w-auto sm:px-4"
          aria-label={triggerLabel}
          aria-haspopup="dialog"
          title={triggerLabel}
          onClick={(event) => {
            triggerRef.current = event.currentTarget;
            setOpen(true);
          }}
        >
          <ArrowRightLeft />
          <span className="hidden sm:inline">
            {unconfirmed ? "Review transfer" : "Transfer"}
          </span>
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent
          showCloseButton={!pending}
          onCloseAutoFocus={onCloseAutoFocus}
          onPointerDownOutside={(event) => {
            if (credentials) event.preventDefault();
          }}
        >
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle ref={resultRef} tabIndex={-1}>
                {credentials
                  ? "Transfer request created"
                  : unconfirmed
                    ? "Transfer not confirmed"
                    : "Create volume transfer"}
              </DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {credentials
                  ? "Share the transfer ID and one-time key only with the intended recipient. The key is not available after closing this dialog."
                  : unconfirmed
                    ? "The request may have succeeded. Check Transfers before submitting another request. If a transfer exists without a key, cancel it before starting over."
                    : `When the recipient accepts, this project loses access to ${volume.name || "this volume"}. The volume cannot be used while the request is pending.`}
              </DialogDescription>
            </DialogHeader>
            {credentials ? (
              <dl className="space-y-3">
                <div>
                  <dt className="text-sm font-medium">Transfer ID</dt>
                  <dd>
                    <ResourceDetailId
                      id={credentials.id}
                      label="Copy transfer ID"
                    />
                  </dd>
                </div>
                <div>
                  <dt className="text-sm font-medium">One-time key</dt>
                  <dd className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 font-mono text-sm wrap-anywhere">
                      {credentials.authKey}
                    </span>
                    <CopyButton
                      size="icon-xs"
                      value={credentials.authKey}
                      label="Copy one-time key"
                      className="shrink-0"
                    />
                  </dd>
                </div>
              </dl>
            ) : unconfirmed ? (
              <ResourceLink href={volumeTransfersHref()}>
                View transfers
              </ResourceLink>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="volume-transfer-name">Name (optional)</Label>
                  <Input
                    id="volume-transfer-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={MAX_CINDER_RESOURCE_NAME}
                    disabled={pending}
                  />
                </div>
                <label className="flex w-fit items-center gap-2 text-sm">
                  <Checkbox
                    checked={includeSnapshots}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      setIncludeSnapshots(checked === true)
                    }
                  />
                  Include snapshots
                </label>
              </>
            )}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant={completed ? "default" : "outline"}
                disabled={pending}
                onClick={close}
              >
                {completed ? "Done" : "Cancel"}
              </Button>
              {!completed ? (
                <Button type="submit" disabled={!eligible} loading={pending}>
                  <ArrowRightLeft /> Create transfer
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
