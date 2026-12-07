"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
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
import type { MutationScope } from "@/lib/mutations";
import { listNovaBootSnapshotCandidates } from "@/lib/openstack/nova-launch-snapshot-actions";

export function InstanceVolumeSnapshotPicker({
  scope,
  value,
  selectedName,
  disabled,
  onSelect,
}: {
  scope: MutationScope;
  value: string;
  selectedName?: string | null;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  const [markers, setMarkers] = useState<string[]>([]);
  const marker = markers.at(-1) ?? null;
  const query = useQuery({
    queryKey: [
      scope.regionId,
      scope.projectId,
      "nova-boot-snapshot-candidates",
      marker,
    ],
    queryFn: () => listNovaBootSnapshotCandidates(scope, marker),
    enabled: Boolean(scope.regionId && scope.projectId),
    retry: false,
  });
  const page = query.data?.ok ? query.data.data : undefined;
  const error = query.isError
    ? "Volume snapshots could not be loaded."
    : query.data && !query.data.ok
      ? query.data.error.message
      : null;
  const choices = page?.snapshots ?? [];
  const next = page?.nextMarker;
  const selected = choices.find(({ id }) => id === value);

  return (
    <div className="space-y-1.5">
      <Label htmlFor="launch-volume-snapshot">Volume snapshot</Label>
      <Select
        value={value}
        onValueChange={onSelect}
        disabled={disabled || query.isPending || !choices.length}
      >
        <SelectTrigger id="launch-volume-snapshot" className="w-full">
          <SelectValue
            placeholder={
              query.isPending
                ? "Loading volume snapshots"
                : "Choose a volume snapshot"
            }
          >
            {value ? (
              <span className="truncate">
                {selectedName || selected?.name || value}
              </span>
            ) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map(({ id, name, size }) => (
            <SelectItem
              key={id}
              value={id}
              textValue={name || id}
              className="py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate">
                  {name || "Unnamed snapshot"} ({size} GiB)
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {id}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {next || markers.length ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Previous snapshot page"
            title="Previous snapshot page"
            disabled={disabled || !markers.length}
            onClick={() => setMarkers((current) => current.slice(0, -1))}
          >
            <ChevronLeft />
          </Button>
          <span className="text-xs tabular-nums text-muted-foreground">
            Page {markers.length + 1}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Next snapshot page"
            title="Next snapshot page"
            disabled={disabled || !next || markers.includes(next)}
            onClick={() => next && setMarkers((current) => [...current, next])}
          >
            <ChevronRight />
          </Button>
        </div>
      ) : null}
      {error ? (
        <div className="space-y-2">
          <MutationAlert>{error}</MutationAlert>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw /> Retry snapshot list
          </Button>
        </div>
      ) : page && !choices.length ? (
        <p className="text-sm text-muted-foreground">
          No available snapshots on this page.
        </p>
      ) : null}
    </div>
  );
}
