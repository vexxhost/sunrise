"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listNovaInstanceKeyPairNames } from "@/lib/openstack/nova-key-pair-read-actions";

export function InstanceKeyPairPicker({
  id,
  regionId,
  projectId,
  value,
  onChange,
  rebuild = false,
  disabled,
}: {
  id: string;
  regionId?: string;
  projectId?: string;
  value: string | null | undefined;
  onChange: (value: string | null | undefined) => void;
  rebuild?: boolean;
  disabled?: boolean;
}) {
  const query = useQuery({
    queryKey: [regionId, projectId, "keypairs", "nova-instance-picker"],
    queryFn: () =>
      listNovaInstanceKeyPairNames({ regionId, projectId: projectId! }),
    enabled: Boolean(regionId && projectId),
    retry: false,
  });
  const names = query.data?.ok ? query.data.data : [];
  const error = query.isError
    ? "Unable to load your key pairs."
    : query.data && !query.data.ok
      ? query.data.error.message
      : null;
  const noneLabel = rebuild ? "Remove key pair" : "No key pair";
  const keepLabel = "Keep current key pair";

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>Key pair</Label>
      <Select
        value={
          value === undefined
            ? "keep"
            : value === null
              ? "none"
              : `key:${value}`
        }
        onValueChange={(option) => {
          if (option === "none") onChange(null);
          else if (option === "keep") onChange(undefined);
          else if (option.startsWith("key:")) onChange(option.slice(4));
        }}
        disabled={disabled}
      >
        <SelectTrigger id={id} aria-describedby={`${id}-status`}>
          <SelectValue>
            {value === undefined ? keepLabel : (value ?? noneLabel)}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
          {rebuild ? <SelectItem value="keep">{keepLabel}</SelectItem> : null}
          <SelectItem value="none">{noneLabel}</SelectItem>
          {names.map((name) => (
            <SelectItem
              key={name}
              value={`key:${name}`}
              textValue={name}
              title={name}
              className="[&>span:last-child]:min-w-0"
            >
              <span className="block truncate">{name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div id={`${id}-status`} className="empty:hidden">
        {error ? (
          <div className="space-y-2">
            <MutationAlert>{error}</MutationAlert>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw /> Retry key pairs
            </Button>
          </div>
        ) : query.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading your key pairs...
          </p>
        ) : !names.length ? (
          <p className="text-sm text-muted-foreground">
            You have no key pairs in this region.
          </p>
        ) : null}
      </div>
    </div>
  );
}
