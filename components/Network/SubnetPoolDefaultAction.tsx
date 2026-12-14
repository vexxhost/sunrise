"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Star, StarOff } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { changeSubnetPoolDefault, getSubnetPoolDefaultCheck } from "@/lib/openstack/neutron-subnet-pool-default-actions";
import type { SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function SubnetPoolDefaultAction({ scope, pool }: { scope: NetworkSharingScope; pool: SubnetPoolChoice }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(pool);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const query = useQuery({
    queryKey: [scope.regionId, scope.projectId, "subnetpool", pool.id, "default-check"],
    queryFn: () => getSubnetPoolDefaultCheck(scope, pool.id),
    enabled: open, staleTime: 0, retry: false,
  });
  const family = `IPv${original.ip_version}`;
  const check = !query.isError && query.data?.ok ? query.data.data : null;
  const checkError = query.isError ? "Could not check the current default pool. Refresh and try again."
    : query.data && !query.data.ok ? query.data.error.message : "";
  const changed = check !== null && check.isDefault !== original.is_default;
  const expected = original.name || original.id;
  const ready = Boolean(check && !changed && !check.blocker && !query.isFetching && original.is_default !== undefined);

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
        const result = await changeSubnetPoolDefault(scope, original.id, {
          isDefault: !original.is_default, revision: original.revision_number, confirmation,
        });
        if (!result.ok) {
          setError(result.error.message);
          void query.refetch();
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", original.id, "shared");
        router.refresh();
      } catch {
        setError("Could not confirm the default change. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button ref={triggerRef} type="button" size="sm" variant="outline" onClick={() => show(true)}>
        {pool.is_default ? <><StarOff /> Clear default</> : <><Star /> Set as default</>}
      </Button>
      <MutationConfirmationDialog open={open} onOpenChange={show}
        onCloseAutoFocus={onCloseAutoFocus}
        title={original.is_default ? `Clear ${family} default pool?` : `Set ${family} default pool?`}
        description={original.is_default
          ? `This pool will no longer be selected for new ${family} allocations that request the region's default. Existing subnets and project access are unchanged.`
          : `New ${family} allocations that request the region's default can use this pool. This does not grant access to new projects or change existing subnets.`}
        confirmLabel={original.is_default ? "Clear default" : "Set as default"}
        confirmDisabled={!ready || confirmation !== expected} error={error} pending={pending} onConfirm={submit}
      >
        <div className="min-w-0 space-y-3">
          <code className="block rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]">{expected}</code>
          {query.isFetching && !query.data ? <p role="status" className="text-sm text-muted-foreground">Checking the current default...</p> : null}
          {checkError ? <MutationAlert>{checkError}</MutationAlert> : null}
          {changed ? <MutationAlert variant="info">This pool&apos;s default status changed. Refresh before trying again.</MutationAlert> : null}
          {check?.blocker ? <MutationAlert variant="info">
            <p>An {family} default pool already exists. Clear its default status before setting a different pool as default.</p>
            {check.blocker.ownedPool ? <ResourceLink href={resourceDetailHref("subnet-pool", check.blocker.ownedPool.id)} prefetch={false} className="mt-1 inline-block [overflow-wrap:anywhere]">
              {check.blocker.ownedPool.name || "View current default pool"}
            </ResourceLink> : null}
          </MutationAlert> : null}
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
