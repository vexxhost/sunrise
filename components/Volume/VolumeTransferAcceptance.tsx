"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, RefreshCw } from "lucide-react";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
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
import { refreshCinderTransferQueries } from "@/hooks/queries/useCinderTransfers";
import { mutationScopeError, type MutationScope } from "@/lib/mutations";
import { cinderTransferAcceptanceInput } from "@/lib/openstack/cinder-transfer";
import {
  acceptCinderTransfer,
  checkCinderTransferOwnership,
} from "@/lib/openstack/cinder-transfer-actions";
import { classifyMutationSubmission } from "@/lib/openstack/mutation-submission";
import {
  resourceDetailHref,
  volumeListHref,
} from "@/lib/resource-detail-paths";

type Receipt = { volumeId: string; confirmed: boolean } | "unconfirmed";

export function VolumeTransferAcceptance({ scope }: { scope: MutationScope }) {
  const { project, region } = useCloudContext();
  const active = !mutationScopeError(
    { projectId: project.id ?? "", regionId: region.id ?? undefined },
    scope,
  );
  const queryClient = useQueryClient();
  const formId = useId();
  const keyRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const submittedIds = useRef(new Set<string>());
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (open && receipt && !pending) headingRef.current?.focus();
  }, [open, pending, receipt]);

  function changeOpen(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    if (!next) {
      setId("");
      setReceipt(null);
      setError(null);
    }
  }

  function refreshVolume(volumeId: string) {
    void refreshCinderTransferQueries(queryClient, scope, volumeId);
    for (const resource of ["snapshots", "project-quotas"] as const) {
      void queryClient.invalidateQueries({
        queryKey: [scope.regionId, scope.projectId, resource],
      });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const keyField = keyRef.current;
    if (inFlight.current || !active || receipt || !keyField) return;
    const input = cinderTransferAcceptanceInput.safeParse({
      id: id.trim(),
      authKey: keyField.value.trim(),
    });
    keyField.value = "";
    if (!input.success) {
      setError("Enter a valid transfer ID and one-time key.");
      return;
    }
    if (submittedIds.current.has(input.data.id)) {
      setError(
        "Acceptance was already submitted for this ID. Check Volumes before trying again.",
      );
      return;
    }
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const [response] = await Promise.allSettled([
          acceptCinderTransfer(scope, input.data),
        ]);
        const submission = classifyMutationSubmission(response, scope);
        if (submission.state === "rejected") {
          setError(submission.message);
          return;
        }
        submittedIds.current.add(input.data.id);
        if (submission.state === "accepted") {
          setReceipt(submission.result.data);
          if (submission.result.data.confirmed)
            refreshVolume(submission.result.data.volumeId);
        } else {
          setReceipt("unconfirmed");
          void queryClient.invalidateQueries({
            queryKey: [scope.regionId, scope.projectId, "volumes"],
          });
        }
      } finally {
        inFlight.current = false;
      }
    });
  }

  function checkStatus() {
    if (
      !active ||
      inFlight.current ||
      !receipt ||
      receipt === "unconfirmed" ||
      receipt.confirmed
    )
      return;
    const { volumeId } = receipt;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await checkCinderTransferOwnership(
          scope,
          volumeId,
        ).catch(() => undefined);
        if (
          result?.ok &&
          !mutationScopeError(result.scope, scope) &&
          result.data.confirmed
        ) {
          setReceipt({ volumeId, confirmed: true });
          refreshVolume(volumeId);
        } else {
          setError(
            "Ownership is not confirmed yet. Check again or review Volumes.",
          );
        }
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <Dialog open={open && active} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button size="lg" disabled={!active}>
          <ArrowDownToLine /> Accept transfer
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!pending}>
        <form autoComplete="off" onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle ref={headingRef} tabIndex={-1}>
              {!receipt
                ? "Accept volume transfer"
                : receipt === "unconfirmed"
                  ? "Acceptance not confirmed"
                  : receipt.confirmed
                    ? "Volume received"
                    : "Verifying volume ownership"}
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {!receipt
                ? `The volume and any snapshots included by the donor will move to ${project.name || scope.projectId} in ${region.name || scope.regionId}.`
                : receipt === "unconfirmed"
                  ? "Cinder may have accepted the transfer. Check Volumes and confirm with the donor before submitting again."
                  : receipt.confirmed
                    ? "The volume now belongs to this project."
                    : "Cinder accepted the request. Check whether the volume has arrived in this project."}
            </DialogDescription>
          </DialogHeader>
          {!receipt ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${formId}-id`}>Transfer ID</Label>
                <Input
                  id={`${formId}-id`}
                  value={id}
                  onChange={(event) => setId(event.target.value)}
                  maxLength={64}
                  required
                  disabled={pending}
                  spellCheck={false}
                  autoCapitalize="none"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${formId}-key`}>One-time key</Label>
                <Input
                  id={`${formId}-key`}
                  type="password"
                  ref={keyRef}
                  maxLength={257}
                  required
                  disabled={pending}
                  autoComplete="off"
                />
              </div>
            </div>
          ) : receipt !== "unconfirmed" && receipt.confirmed ? (
            <ResourceLink href={resourceDetailHref("volume", receipt.volumeId)}>
              View volume
            </ResourceLink>
          ) : (
            <ResourceLink href={volumeListHref()}>View volumes</ResourceLink>
          )}
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              type="button"
              variant={
                receipt && (receipt === "unconfirmed" || receipt.confirmed)
                  ? "default"
                  : "outline"
              }
              disabled={pending}
              onClick={() => changeOpen(false)}
            >
              {receipt ? "Close" : "Cancel"}
            </Button>
            {!receipt ? (
              <Button type="submit" loading={pending}>
                <ArrowDownToLine /> Accept transfer
              </Button>
            ) : receipt !== "unconfirmed" && !receipt.confirmed ? (
              <Button type="button" loading={pending} onClick={checkStatus}>
                <RefreshCw /> Check status
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
