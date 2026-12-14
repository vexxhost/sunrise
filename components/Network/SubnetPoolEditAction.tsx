"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { SubnetPoolQuotaField } from "@/components/Network/SubnetPoolQuotaField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { updateSubnetPool } from "@/lib/openstack/neutron-subnet-pool-actions";
import { poolLengthBoundsError, subnetPoolQuotaInputSchema, type SubnetPoolChoice, type UpdateSubnetPoolInput } from "@/lib/openstack/neutron-subnet-pool-model";

const lengths = [
  ["minimum", "Minimum length"],
  ["defaultLength", "Default length"],
  ["maximum", "Maximum length"],
] as const;

function fields(pool: SubnetPoolChoice) {
  return {
    name: pool.name, description: pool.description ?? "",
    minimum: String(pool.min_prefixlen), defaultLength: String(pool.default_prefixlen), maximum: String(pool.max_prefixlen),
    defaultQuota: String(pool.default_quota ?? 0),
  };
}

export function SubnetPoolEditAction({ scope, pool, canAddPrefixes }: { scope: NetworkSharingScope; pool: SubnetPoolChoice; canAddPrefixes: boolean }) {
  const field = useId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(pool);
  const [form, setForm] = useState(() => fields(pool));
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const number = (key: typeof lengths[number][0]) => form[key] ? Number(form[key]) : NaN;
  const bounds = { minimum: number("minimum"), defaultLength: number("defaultLength"), maximum: number("maximum") };
  const boundsError = poolLengthBoundsError(bounds, original.ip_version);
  const parsedQuota = original.default_quota === undefined ? undefined : subnetPoolQuotaInputSchema.safeParse(form.defaultQuota);
  const changes: UpdateSubnetPoolInput["changes"] = {};
  if (form.name.trim() !== original.name.trim()) changes.name = form.name;
  if (form.description.trim() !== (original.description ?? "").trim()) changes.description = form.description;
  if (bounds.minimum !== original.min_prefixlen) changes.minimum = bounds.minimum;
  if (bounds.defaultLength !== original.default_prefixlen) changes.defaultLength = bounds.defaultLength;
  if (bounds.maximum !== original.max_prefixlen) changes.maximum = bounds.maximum;
  if (parsedQuota?.success && parsedQuota.data !== (original.default_quota ?? 0)) changes.defaultQuota = parsedQuota.data;
  const valid = Object.keys(changes).length > 0 && !boundsError && parsedQuota?.success !== false &&
    (changes.name === undefined || Boolean(form.name.trim()));

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setOriginal(pool);
    setForm(fields(pool));
    setError("");
  }

  function submit() {
    if (!valid || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await updateSubnetPool(scope, original.id, {
          changes, revision: original.revision_number,
          ...(changes.defaultQuota !== undefined ? { previousQuota: original.default_quota } : {}),
        });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", original.id, "shared");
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
          <Button type="button" variant="outline"><Pencil /> Edit</Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>Edit subnet pool</DialogTitle>
            <DialogDescription>Prefix length and quota changes apply to future allocations. Existing subnets and grants stay unchanged.</DialogDescription>
            {canAddPrefixes ? <p className="text-sm text-muted-foreground">
              Use <strong>Add prefixes</strong> to expand the pool. Neutron merges adjacent CIDRs when they form one larger block.
              {pool.ip_version === 4 ? <> For example, <code>10.10.0.0/16</code> and <code>10.11.0.0/16</code> become <code>10.10.0.0/15</code>.</> : null}
            </p> : null}
          </DialogHeader>
          <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-name`}>Name</Label>
              <Input id={`${field}-name`} autoFocus required={changes.name !== undefined} maxLength={255} value={form.name}
                disabled={pending} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-description`}>Description</Label>
              <Input id={`${field}-description`} maxLength={255} value={form.description}
                disabled={pending} onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <div className="grid grid-cols-3 gap-2 sm:gap-4">
                {lengths.map(([key, label]) => (
                  <div className="min-w-0 space-y-1.5" key={key}>
                    <Label htmlFor={`${field}-${key}`} className="h-9 text-xs leading-tight sm:h-auto sm:text-sm">{label}</Label>
                    <Input id={`${field}-${key}`} type="number" inputMode="numeric" min={0} max={original.ip_version === 4 ? 32 : 128}
                      value={form[key]} disabled={pending} required aria-invalid={Boolean(boundsError)}
                      aria-describedby={boundsError ? `${field}-bounds` : undefined}
                      onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
                  </div>
                ))}
              </div>
              {boundsError ? <p id={`${field}-bounds`} role="alert" className="text-xs text-destructive">{boundsError}</p> : null}
            </div>
            {parsedQuota ? <SubnetPoolQuotaField id={`${field}-quota`} ipVersion={original.ip_version} value={form.defaultQuota}
              disabled={pending} error={parsedQuota.success ? undefined : parsedQuota.error.issues[0]?.message}
              onChange={(defaultQuota) => setForm({ ...form, defaultQuota })} /> : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(false)}>Cancel</Button>
              <Button type="submit" disabled={!valid} loading={pending}>Save changes</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
