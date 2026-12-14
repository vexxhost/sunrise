"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { FloatingIpReleasePtrWarning } from "@/components/Network/FloatingIpReleasePtrWarning";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { FloatingIpReverseDnsTarget } from "@/hooks/queries/useFloatingIpReverseDns";
import type { MutationResult } from "@/lib/mutations";

export function DisassociateFloatingIpDialog({
  projectId,
  regionId,
  address,
  releasePtr,
  releaseWarning,
  attachment,
  onChange,
  onClose,
  onCloseAutoFocus,
  onSuccess,
}: {
  projectId: string;
  regionId: string;
  address: string;
  releasePtr?: Omit<FloatingIpReverseDnsTarget, "address">;
  releaseWarning?: string;
  attachment: React.ReactNode;
  onChange: (release: boolean) => Promise<MutationResult<null>>;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onSuccess: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const releaseId = useId();
  const [release, setRelease] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [requiresNewTarget, setRequiresNewTarget] = useState(false);
  const inFlight = useRef(false);
  const refreshAssociation = () =>
    queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
  const recoverUncertainResult = () => {
    setRequiresNewTarget(true);
    setError(
      "The result could not be confirmed. Close this dialog and check the association on the affected resource and in the Floating IPs list before trying again.",
    );
    void refreshAssociation();
  };
  const close = () => {
    if (!pending && !inFlight.current) onClose();
  };
  const run = () => {
    if (inFlight.current || requiresNewTarget) return;
    inFlight.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await onChange(release);
        if (!result.ok) {
          const { code, status, message } = result.error;
          const uncertain =
            code === "invalid-response" ||
            code === "network-error" ||
            code === "unknown" ||
            status === 408 ||
            (status ?? 0) >= 500;
          if (uncertain) {
            recoverUncertainResult();
            return;
          }
          const needsRefresh = code === "conflict" || code === "not-found";
          setError(
            needsRefresh
              ? `${message} Close this dialog to check the association.`
              : message,
          );
          if (needsRefresh) {
            setRequiresNewTarget(true);
            await refreshAssociation();
          }
          return;
        }
        await refreshAssociation();
        onSuccess(result.message);
      } catch {
        recoverUncertainResult();
      } finally {
        inFlight.current = false;
      }
    });
  };
  return (
    <MutationConfirmationDialog
      open
      onOpenChange={(open) => !open && close()}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Disassociate Floating IP?"
      description={
        <>
          Disassociate <strong>{address}</strong> from {attachment}.
          {!release
            ? " The address will remain allocated to this project."
            : null}
        </>
      }
      confirmLabel={release ? "Disassociate and release" : "Disassociate"}
      confirmDisabled={requiresNewTarget}
      pending={pending}
      pendingLabel={release ? "Releasing" : "Disassociating"}
      variant="destructive"
      error={error}
      onConfirm={run}
    >
      <div className="flex items-start gap-3 rounded-md border p-3">
        <Checkbox
          id={releaseId}
          aria-describedby={`${releaseId}-description`}
          checked={release}
          disabled={pending || requiresNewTarget}
          onCheckedChange={(checked) => {
            if (inFlight.current || requiresNewTarget) return;
            setRelease(checked === true);
            setError("");
          }}
        />
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={releaseId}>Also release this Floating IP</Label>
          <p
            id={`${releaseId}-description`}
            className="text-sm text-muted-foreground"
          >
            Return the address to the external pool. It may be assigned to
            another project.{releaseWarning ? ` ${releaseWarning}` : null}
          </p>
        </div>
      </div>
      {release && releasePtr ? (
        <FloatingIpReleasePtrWarning
          scope={{ projectId, regionId }}
          target={{ ...releasePtr, address }}
        />
      ) : null}
    </MutationConfirmationDialog>
  );
}
