"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { getSubnetPoolScopeChoices, updateSubnetPoolAddressScope } from "@/lib/openstack/neutron-subnet-pool-actions";
import type { SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";

export function SubnetPoolScopeAction({ scope, pool }: { scope: NetworkSharingScope; pool: SubnetPoolChoice }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(pool);
  const [selection, setSelection] = useState("none");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "subnetpool", pool.id, "scope-change-choices"],
    queryFn: () => getSubnetPoolScopeChoices(scope, pool.id),
    enabled: open, staleTime: 0, retry: false,
  });
  const choices = query.data?.ok ? query.data.data : [];
  const failure = query.isError ? "Could not load eligible address scopes. Refresh before retrying."
    : query.data && !query.data.ok ? query.data.error.message : "";
  const addressScopeId = selection === "none" ? null : selection;
  const previousScopeId = original.address_scope_id;
  const valid = query.data?.ok && !query.isError && !query.isFetching && previousScopeId !== undefined &&
    addressScopeId !== previousScopeId && (addressScopeId === null || choices.some((choice) => choice.id === addressScopeId));

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setOriginal(pool);
    setSelection(pool.address_scope_id ?? "none");
    setAcknowledged(false);
    setError("");
  }

  function submit() {
    if (!valid || !acknowledged || previousScopeId === undefined || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await updateSubnetPoolAddressScope(scope, original.id, {
          addressScopeId, previousScopeId, revision: original.revision_number, acknowledgeRoutingImpact: true,
        });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", original.id, "shared");
        void queryClient.invalidateQueries({ predicate: ({ queryKey: [region, , catalog] }) =>
          region === scope.regionId && (catalog === "network" || catalog === "networks" || catalog === "shared-networks") });
        router.refresh();
      } catch {
        setError("Could not confirm the address scope change. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={show}>
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="outline"><Pencil /> {pool.address_scope_id ? "Change address scope" : "Set address scope"}</Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>Change address scope</DialogTitle>
            <DialogDescription>IPv{pool.ip_version} subnet pool</DialogDescription>
          </DialogHeader>
          <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            {query.isFetching && !query.data ? <p role="status" className="text-sm text-muted-foreground">Checking eligible address scopes…</p> : null}
            {failure ? <MutationAlert variant="info">{failure}</MutationAlert> : null}
            {query.data?.ok && !query.isError ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={`${field}-scope`}>Address scope</Label>
                  <Select value={selection} onValueChange={(value) => { setSelection(value); setAcknowledged(false); setError(""); }} disabled={pending || query.isFetching}>
                    <SelectTrigger id={`${field}-scope`} className="h-14 w-full min-w-0 [&>span]:min-w-0"><SelectValue /></SelectTrigger>
                    <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
                      <SelectItem value="none">No address scope</SelectItem>
                      {choices.map((choice) => <NetworkPickerSelectItem key={choice.id} network={choice} unnamed="Unnamed address scope" />)}
                    </SelectContent>
                  </Select>
                  {!choices.length ? <p className="text-sm text-muted-foreground">The active project has no eligible IPv{pool.ip_version} address scopes.</p> : null}
                </div>
                {valid ? <div className="flex items-start gap-2 rounded-md border p-3">
                  <Checkbox id={`${field}-routing`} checked={acknowledged} disabled={pending} onCheckedChange={(checked) => setAcknowledged(checked === true)} className="mt-0.5" />
                  <Label className="min-w-0 leading-snug" htmlFor={`${field}-routing`}>I understand this can change routing and NAT for existing subnets.</Label>
                </div> : null}
              </>
            ) : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(false)}>Cancel</Button>
              <Button type="submit" disabled={!valid || !acknowledged} loading={pending}>Save address scope</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
