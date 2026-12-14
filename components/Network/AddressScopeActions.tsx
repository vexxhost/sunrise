"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { createAddressScope, deleteAddressScope, renameAddressScope } from "@/lib/openstack/neutron-address-scope-actions";
import { addressScopeRenameSchema, type AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function AddressScopeActions({ scope, resource }: { scope: NetworkSharingScope; resource?: AddressScopeChoice }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn();
  const [dialog, setDialog] = useState<"save" | "delete" | null>(null);
  const [name, setName] = useState("");
  const [ipVersion, setIpVersion] = useState<4 | 6>(4);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const command = resource ? "Rename address scope" : "Create address scope";
  const requiredConfirmation = resource?.name || resource?.id;
  const valid = addressScopeRenameSchema.safeParse({ name }).success && name.trim() !== resource?.name;

  function show(next: typeof dialog) {
    if (inFlight.current) return;
    setName(resource?.name ?? "");
    setIpVersion(4);
    setConfirmation("");
    setError("");
    setDialog(next);
  }

  function submit() {
    const deleting = dialog === "delete";
    if (!dialog || inFlight.current || (deleting ? !resource || confirmation !== requiredConfirmation : !valid)) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = resource
          ? deleting ? await deleteAddressScope(scope, resource.id, confirmation) : await renameAddressScope(scope, resource.id, { name })
          : await createAddressScope(scope, { name, ipVersion });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        if (deleting) skipFocusReturn();
        setDialog(null);
        const id = resource?.id ?? result.data?.id;
        if (id) void invalidateNeutronGrantQueries(queryClient, scope.regionId, "address_scope", id, "shared");
        if (deleting) router.replace("/networking/address-scopes");
        else if (!resource && id) router.push(resourceDetailHref("address-scope", id));
        else router.refresh();
      } catch {
        setError("Could not confirm the change. Refresh before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Dialog open={dialog === "save"} onOpenChange={(open) => show(open ? "save" : null)}>
        <div className="flex flex-wrap gap-2">
          <DialogTrigger asChild>
            <Button type="button" variant={resource ? "outline" : "default"}>
              {resource ? <Pencil /> : <Plus />}{resource ? "Rename" : command}
            </Button>
          </DialogTrigger>
          {resource ? <Button ref={triggerRef} type="button" variant="outline" tone="danger" onClick={() => show("delete")}><Trash2 /> Delete</Button> : null}
        </div>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>{command}</DialogTitle>
            <DialogDescription>{resource ? `IPv${resource.ip_version} scope` : "The IP version cannot be changed after creation."}</DialogDescription>
          </DialogHeader>
          <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-name`}>Name</Label>
              <Input id={`${field}-name`} autoFocus required maxLength={255} value={name} disabled={pending} onChange={(event) => setName(event.target.value)} />
            </div>
            {!resource ? <div className="space-y-2">
              <Label id={`${field}-family`}>IP version</Label>
              <RadioGroup aria-labelledby={`${field}-family`} className="flex gap-4" value={String(ipVersion)} onValueChange={(value) => setIpVersion(value === "6" ? 6 : 4)} disabled={pending}>
                {[4, 6].map((version) => <div key={version} className="flex items-center gap-2">
                  <RadioGroupItem value={String(version)} id={`${field}-ipv${version}`} />
                  <Label htmlFor={`${field}-ipv${version}`}>IPv{version}</Label>
                </div>)}
              </RadioGroup>
            </div> : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(null)}>Cancel</Button>
              <Button type="submit" disabled={!valid} loading={pending}>{resource ? "Save changes" : command}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {resource ? <MutationConfirmationDialog
        open={dialog === "delete"} onOpenChange={(open) => show(open ? "delete" : null)}
        onCloseAutoFocus={onCloseAutoFocus}
        title="Delete address scope?" description="Neutron rejects deletion while any subnet pool is associated with this scope."
        confirmLabel="Delete address scope" confirmDisabled={confirmation !== requiredConfirmation}
        pending={pending} pendingLabel="Deleting" error={error} variant="destructive" onConfirm={submit}
      >
        <div className="min-w-0 space-y-2">
          <code className="block rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]">{requiredConfirmation}</code>
          <Label htmlFor={`${field}-confirmation`}>Enter the scope {resource.name ? "name" : "ID"} to confirm</Label>
          <Input id={`${field}-confirmation`} autoFocus value={confirmation} disabled={pending} onChange={(event) => { setConfirmation(event.target.value); setError(""); }} />
        </div>
      </MutationConfirmationDialog> : null}
    </>
  );
}
