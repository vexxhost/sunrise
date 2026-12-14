"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { SubnetPoolQuotaField } from "@/components/Network/SubnetPoolQuotaField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { addressScopeChoicesQueryOptions, invalidateNeutronGrantQueries } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import { createSubnetPool } from "@/lib/openstack/neutron-subnet-pool-actions";
import { poolLengthDefaults, subnetPoolCreateSchema, subnetPoolQuotaInputSchema } from "@/lib/openstack/neutron-subnet-pool-model";

const lengths = [
  ["minimum", "Minimum length"],
  ["defaultLength", "Default length"],
  ["maximum", "Maximum length"],
] as const;
const initial = { name: "", description: "", ipVersion: 4 as 4 | 6, prefixes: "", minimum: "", defaultLength: "", maximum: "", defaultQuota: "", addressScopeId: "none" };

export function SubnetPoolCreateAction({ scope, addressScopesSupported }: { scope: NetworkSharingScope; addressScopesSupported: boolean }) {
  const field = useId();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(initial);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const addressScopes = useQuery({ ...addressScopeChoicesQueryOptions(scope), enabled: open && addressScopesSupported });
  const scopes = (addressScopes.data ?? []).filter(({ ip_version }) => ip_version === form.ipVersion);
  const prefixes = form.prefixes.split(/\r?\n/).map((prefix) => prefix.trim()).filter(Boolean);
  const defaults = poolLengthDefaults(prefixes, form.ipVersion);
  const number = (key: keyof typeof defaults) => form[key] ? Number(form[key]) : defaults[key];
  const addressScopeId = addressScopesSupported && form.addressScopeId !== "none" ? form.addressScopeId : undefined;
  const scopeReady = !addressScopeId || (addressScopes.isSuccess && !addressScopes.isFetching && scopes.some(({ id }) => id === addressScopeId));
  const parsedQuota = form.defaultQuota === "" ? undefined : subnetPoolQuotaInputSchema.safeParse(form.defaultQuota);
  const parsed = subnetPoolCreateSchema.safeParse({
    name: form.name, description: form.description, ipVersion: form.ipVersion, prefixes, addressScopeId,
    minimum: number("minimum"), defaultLength: number("defaultLength"), maximum: number("maximum"),
    defaultQuota: parsedQuota?.success ? parsedQuota.data : undefined,
  });
  const quotaError = parsedQuota?.success === false ? parsedQuota.error.issues[0]?.message : undefined;
  const issues = parsed.success ? [] : parsed.error.issues;
  const prefixError = prefixes.length ? issues.find(({ path }) => path[0] === "prefixes")?.message : undefined;
  const lengthError = issues.find(({ path }) => lengths.some(([key]) => key === path[0]))?.message;

  function show(next: boolean) {
    if (inFlight.current) return;
    setOpen(next);
    setForm(initial);
    setError("");
  }

  function submit() {
    if (!parsed.success || parsedQuota?.success === false || !scopeReady || inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await createSubnetPool(scope, parsed.data);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setOpen(false);
        void invalidateNeutronGrantQueries(queryClient, scope.regionId, "subnetpool", result.data.id, "shared");
      } catch {
        setError("Could not confirm pool creation. Refresh the list before trying again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={show}>
        <DialogTrigger asChild>
          <Button type="button"><Plus /> Create subnet pool</Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>Create subnet pool</DialogTitle>
            <DialogDescription>New pools are private and non-default.</DialogDescription>
          </DialogHeader>
          <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-name`}>Name</Label>
              <Input id={`${field}-name`} autoFocus required maxLength={255} value={form.name} disabled={pending}
                onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-description`}>Description</Label>
              <Input id={`${field}-description`} maxLength={255} value={form.description} disabled={pending}
                onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-family`}>IP version</Label>
              <Select value={String(form.ipVersion)} disabled={pending} onValueChange={(value) => setForm({
                ...form, ipVersion: value === "6" ? 6 : 4, minimum: "", defaultLength: "", maximum: "", defaultQuota: "", addressScopeId: "none",
              })}>
                <SelectTrigger id={`${field}-family`} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="4">IPv4</SelectItem><SelectItem value="6">IPv6</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-prefixes`}>Prefixes (one CIDR per line)</Label>
              <Textarea id={`${field}-prefixes`} required rows={3} maxLength={4160} disabled={pending} value={form.prefixes}
                className="resize-y break-all font-mono" placeholder={form.ipVersion === 4 ? "192.0.2.0/24" : "2001:db8::/48"}
                aria-invalid={Boolean(prefixError)} aria-describedby={prefixError ? `${field}-prefix-error` : undefined}
                onChange={(event) => setForm({ ...form, prefixes: event.target.value })} />
              {prefixError ? <p id={`${field}-prefix-error`} role="alert" className="text-xs text-destructive">{prefixError}</p> : null}
            </div>
            <div className="space-y-1.5">
              <div className="grid grid-cols-3 gap-2 sm:gap-4">
                {lengths.map(([key, label]) => (
                  <div className="min-w-0 space-y-1.5" key={key}>
                    <Label className="h-9 text-xs leading-tight sm:h-auto sm:text-sm" htmlFor={`${field}-${key}`}>{label}</Label>
                    <Input id={`${field}-${key}`} type="number" inputMode="numeric" min={0} max={defaults.maximum}
                      value={form[key]} placeholder={String(defaults[key])} disabled={pending}
                      aria-invalid={Boolean(lengthError)} aria-describedby={lengthError ? `${field}-length-error` : undefined}
                      onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
                  </div>
                ))}
              </div>
              {lengthError ? <p id={`${field}-length-error`} role="alert" className="text-xs text-destructive">{lengthError}</p> : null}
            </div>
            <SubnetPoolQuotaField id={`${field}-quota`} ipVersion={form.ipVersion} value={form.defaultQuota}
              disabled={pending} error={quotaError} optional onChange={(defaultQuota) => setForm({ ...form, defaultQuota })} />
            {addressScopesSupported ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${field}-scope`}>Address scope</Label>
                <Select value={form.addressScopeId} onValueChange={(value) => setForm({ ...form, addressScopeId: value })} disabled={pending}>
                  <SelectTrigger id={`${field}-scope`} className="h-14 w-full min-w-0 [&>span]:min-w-0"><SelectValue /></SelectTrigger>
                  <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
                    <SelectItem value="none">No address scope</SelectItem>
                    {scopes.map((addressScope) => <NetworkPickerSelectItem key={addressScope.id} network={addressScope} unnamed="Unnamed address scope" />)}
                  </SelectContent>
                </Select>
                {addressScopes.isError ? (
                  <div className="flex flex-wrap items-start gap-2">
                    <MutationAlert variant="info">Address scopes could not be loaded.</MutationAlert>
                    <Button type="button" variant="outline" size="sm" loading={addressScopes.isFetching} onClick={() => void addressScopes.refetch()}><RefreshCw /> Retry</Button>
                  </div>
                ) : addressScopeId && addressScopes.isSuccess && !scopeReady && !addressScopes.isFetching ? (
                  <MutationAlert>This address scope is no longer available.</MutationAlert>
                ) : null}
              </div>
            ) : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => show(false)}>Cancel</Button>
              <Button type="submit" disabled={!parsed.success || parsedQuota?.success === false || !scopeReady} loading={pending}>Create subnet pool</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
