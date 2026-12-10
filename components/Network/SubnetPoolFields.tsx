"use client";

import { RefreshCw, Star } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SubnetPoolChoice } from "@/lib/openstack/neutron-policy-resource-choices";

export function SubnetPoolFields({
  pools, selected, defaultPool, usingDefault, defaultSelectionLost,
  emptyMessage, prefix, prefixError, disabled, loading, failed,
  onSelect, onUseDefault, onPrefixChange, onRetry,
}: {
  pools: SubnetPoolChoice[];
  selected: SubnetPoolChoice | undefined;
  defaultPool: SubnetPoolChoice | undefined;
  usingDefault: boolean;
  defaultSelectionLost: boolean;
  emptyMessage: string;
  prefix: string;
  prefixError: string | null;
  disabled: boolean;
  loading: boolean;
  failed: boolean;
  onSelect: (id: string) => void;
  onUseDefault: () => void;
  onPrefixChange: (value: string) => void;
  onRetry: () => void;
}) {
  return (
    <div className="min-w-0 space-y-3 sm:col-span-2">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="subnet-pool">Subnet pool</Label>
          {defaultPool ? (
            <Button type="button" size="sm" variant="outline"
              disabled={disabled || loading || failed || usingDefault} onClick={onUseDefault}>
              <Star /> Use default pool
            </Button>
          ) : null}
        </div>
        <Select value={selected?.id ?? ""} onValueChange={onSelect} disabled={disabled || failed || !pools.length}>
          <SelectTrigger id="subnet-pool" className="h-14 w-full min-w-0 [&>span]:min-w-0">
            <SelectValue placeholder={loading && !pools.length ? "Loading subnet pools" : "Select a subnet pool"} />
          </SelectTrigger>
          <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
            {pools.map((pool) => (
              <NetworkPickerSelectItem key={pool.id} network={pool} unnamed="Unnamed subnet pool"
                detail={pool.is_default ? `Default pool · /${pool.default_prefixlen}` : `Default /${pool.default_prefixlen}`} />
            ))}
          </SelectContent>
        </Select>
      </div>
      {failed ? (
        <div className="flex flex-wrap items-start gap-2">
          <MutationAlert>Could not load usable subnet pools.</MutationAlert>
          <Button type="button" size="sm" variant="outline" loading={loading} onClick={onRetry}><RefreshCw /> Retry</Button>
        </div>
      ) : !loading && !pools.length ? (
        <p role="status" className="text-sm text-muted-foreground">{emptyMessage}</p>
      ) : null}
      {defaultSelectionLost && !loading && !failed ? (
        <MutationAlert>The default pool changed or is no longer available. Select a pool again.</MutationAlert>
      ) : null}
      {selected && !failed ? (
        <div className="space-y-1.5">
          <Label htmlFor="subnet-pool-prefix">Prefix length</Label>
          <Input id="subnet-pool-prefix" type="number" inputMode="numeric" value={prefix} disabled={disabled}
            min={selected.min_prefixlen} max={selected.max_prefixlen}
            placeholder={`Default: /${selected.default_prefixlen}`}
            aria-invalid={Boolean(prefixError)} aria-describedby="subnet-pool-prefix-help"
            onChange={(event) => onPrefixChange(event.target.value)} />
          {prefixError ? (
            <p id="subnet-pool-prefix-help" className="text-xs text-destructive" role="alert">{prefixError}</p>
          ) : (
            <p id="subnet-pool-prefix-help" className="text-xs text-muted-foreground">
              {selected.min_prefixlen === selected.max_prefixlen ? `/${selected.min_prefixlen} only.`
                : `Allowed: /${selected.min_prefixlen} to /${selected.max_prefixlen}.`}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
