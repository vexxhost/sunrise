"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { addSubnetPoolPrefixes } from "@/lib/openstack/neutron-subnet-pool-actions";
import { subnetPoolPrefixError, subnetPoolPrefixListSchema } from "@/lib/openstack/neutron-subnet-pool-model";

export function SubnetPoolAddPrefixesAction({ scope, poolId, ipVersion }: { scope: NetworkSharingScope; poolId: string; ipVersion: 4 | 6 }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const prefixes = text.split(/\r?\n/).map((prefix) => prefix.trim()).filter(Boolean);
  const parsed = subnetPoolPrefixListSchema.safeParse(prefixes);
  const prefixError = prefixes.length && (parsed.success
    ? parsed.data.map((prefix, index) => {
        const problem = subnetPoolPrefixError(prefix, ipVersion);
        return problem ? `Prefix ${index + 1}: ${problem}` : null;
      }).find(Boolean)
    : "Enter up to 64 valid pool prefixes.");

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setText("");
    setError("");
    setNotice("");
  }

  function submit() {
    if (!parsed.success || prefixError || notice || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await addSubnetPoolPrefixes(scope, poolId, parsed.data);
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
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", poolId, "shared");
        router.refresh();
      } catch {
        setError("Could not confirm the changes. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={show}>
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="outline"><Plus /> Add prefixes</Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>Add prefixes</DialogTitle>
            <DialogDescription>Existing allocations stay in the pool. Neutron can merge adjacent CIDRs, and already-covered CIDRs do not add address space.</DialogDescription>
          </DialogHeader>
          <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor={field}>Prefixes (one CIDR per line)</Label>
              <Textarea id={field} autoFocus required rows={4} maxLength={4160} disabled={pending} value={text}
                className="resize-y break-all font-mono" placeholder={ipVersion === 4 ? "198.51.100.0/24" : "2001:db8::/48"}
                aria-invalid={Boolean(prefixError)} aria-describedby={prefixError ? `${field}-error` : undefined}
                onChange={(event) => { setText(event.target.value); setNotice(""); setError(""); }} />
              {prefixError ? <p id={`${field}-error`} role="alert" className="text-xs text-destructive">{prefixError}</p> : null}
            </div>
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            {notice ? <MutationAlert variant="info">{notice}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(false)}>Cancel</Button>
              <Button type="submit" disabled={!parsed.success || Boolean(prefixError || notice)} loading={pending}>Add prefixes</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
