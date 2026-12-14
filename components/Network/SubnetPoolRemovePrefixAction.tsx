"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Minus } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { removeSubnetPoolPrefix } from "@/lib/openstack/neutron-subnet-pool-actions";
import { subnetPoolPrefixRemovalError, type SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";

export function SubnetPoolRemovePrefixAction({ scope, pool }: { scope: NetworkSharingScope; pool: SubnetPoolChoice }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(pool);
  const [prefix, setPrefix] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const value = prefix.trim();
  const prefixError = value ? subnetPoolPrefixRemovalError(value, original) : null;

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setOriginal(pool);
    setPrefix("");
    setError("");
    setNotice("");
  }

  function submit() {
    if (!value || prefixError || notice || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await removeSubnetPoolPrefix(scope, original.id, { prefix: value, revision: original.revision_number });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        if (!result.data.changed) {
          setNotice(result.message);
          router.refresh();
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", original.id, "shared");
        router.refresh();
      } catch {
        setError("Could not confirm the prefix removal. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button ref={triggerRef} type="button" size="sm" variant="outline" tone="danger" onClick={() => show(true)}><Minus /> Remove prefix</Button>
      <MutationConfirmationDialog
        open={open} onOpenChange={show} title="Remove subnet pool prefix"
        onCloseAutoFocus={onCloseAutoFocus}
        description="Remove an unallocated CIDR from this pool. Removing part of a prefix can split it into smaller ranges."
        confirmLabel="Remove prefix" variant="destructive" confirmDisabled={!value || Boolean(prefixError || notice)}
        pending={pending} pendingLabel="Removing" error={error} onConfirm={submit}
      >
        <div className="space-y-1.5">
          <Label htmlFor={field}>CIDR to remove</Label>
          <Input id={field} autoFocus disabled={pending} value={prefix} maxLength={64} className="font-mono" autoComplete="off" spellCheck={false}
            aria-invalid={Boolean(prefixError)} aria-describedby={prefixError ? `${field}-error` : undefined}
            placeholder={original.ip_version === 4 ? "198.51.100.128/25" : "2001:db8:0:1::/64"}
            onChange={(event) => { setPrefix(event.target.value); setError(""); setNotice(""); }} />
          {prefixError ? <p id={`${field}-error`} className="text-xs text-destructive" role="alert">{prefixError}</p> : null}
        </div>
        {notice ? <MutationAlert variant="info">{notice}</MutationAlert> : null}
      </MutationConfirmationDialog>
    </>
  );
}
