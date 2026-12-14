"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { deleteSubnetPool, getSubnetPoolDeleteCheck } from "@/lib/openstack/neutron-subnet-pool-actions";
import { subnetPoolDeletionBlockers, type SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function SubnetPoolDeleteAction({ scope, pool }: { scope: NetworkSharingScope; pool: SubnetPoolChoice }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(pool);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "subnetpool", pool.id, "delete-check"],
    queryFn: () => getSubnetPoolDeleteCheck(scope, pool.id),
    enabled: open, staleTime: 0, retry: false,
  });
  const check = !query.isError && query.data?.ok ? query.data.data : null;
  const blockers = check ? subnetPoolDeletionBlockers(check) : [];
  const checkError = query.isError ? "Could not check the pool's dependencies. Try again."
    : query.data && !query.data.ok ? query.data.error.message : "";
  const expected = original.name || original.id;
  const ready = Boolean(check && !blockers.length && !query.isFetching);

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setOriginal(pool);
    setConfirmation("");
    setError("");
  }

  function submit() {
    if (!ready || confirmation !== expected || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await deleteSubnetPool(scope, original.id, { confirmation, revision: original.revision_number });
        if (!result.ok) {
          setError(result.error.message);
          void query.refetch();
          return;
        }
        skipFocusReturn();
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", original.id, "shared");
        router.replace("/networking/subnet-pools");
      } catch {
        setError("Could not confirm deletion. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button ref={triggerRef} type="button" variant="outline" tone="danger" onClick={() => show(true)}><Trash2 /> Delete</Button>
      <MutationConfirmationDialog open={open} onOpenChange={show} title="Delete subnet pool?"
        onCloseAutoFocus={onCloseAutoFocus}
        description="This permanently deletes the pool. Its address scope, if any, is kept."
        confirmLabel="Delete subnet pool" confirmDisabled={!ready || confirmation !== expected}
        error={error} pending={pending} pendingLabel="Deleting" variant="destructive" onConfirm={submit}
      >
        <div className="min-w-0 space-y-3">
          <code className="block rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]">{expected}</code>
          {query.isFetching && !query.data ? <p role="status" className="text-sm text-muted-foreground">Checking pool dependencies...</p> : null}
          {checkError ? <MutationAlert>{checkError}</MutationAlert> : null}
          {blockers.length ? <MutationAlert variant="info">
            <ul className="space-y-1">{blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
          </MutationAlert> : null}
          {check?.subnets.length ? <ul aria-label="Allocated subnets" className="max-h-32 divide-y overflow-y-auto rounded-md border">
            {check.subnets.map((subnet) => <li key={subnet.id} className="flex flex-wrap items-baseline justify-between gap-1 px-3 py-2 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">{subnet.name || "Unnamed subnet"} <code>{subnet.cidr}</code></span>
              <ResourceLink href={resourceDetailHref("network", subnet.networkId)} prefetch={false} aria-label={`View network for ${subnet.name || subnet.cidr}`}>View network</ResourceLink>
            </li>)}
          </ul> : null}
          {check && check.ownedSubnetCount > check.subnets.length ? <p className="text-xs text-muted-foreground">Showing {check.subnets.length} of {check.ownedSubnetCount} subnets in this project.</p> : null}
          {check?.hasOtherSubnets ? <p className="text-xs text-muted-foreground">Some allocations aren&apos;t owned by this project.</p> : null}
          {blockers.length || checkError ? <Button type="button" size="sm" variant="outline" disabled={pending} loading={query.isFetching} onClick={() => { setError(""); void query.refetch(); }}><RefreshCw /> Recheck dependencies</Button> : null}
          {ready ? <div className="space-y-1.5">
            <Label htmlFor={`${field}-confirm`}>Enter the pool {original.name ? "name" : "ID"} to confirm</Label>
            <Input id={`${field}-confirm`} value={confirmation} maxLength={255} disabled={pending} autoComplete="off" spellCheck={false}
              onChange={(event) => { setConfirmation(event.target.value); setError(""); }} />
          </div> : null}
        </div>
      </MutationConfirmationDialog>
    </>
  );
}
