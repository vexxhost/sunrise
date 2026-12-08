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
import { listNovaBootVolumeCandidates } from "@/lib/openstack/nova-launch-volume-actions";

export function InstanceBlockStorageSourcePicker({
  kind,
  scope,
  value,
  selectedName,
  disabled,
  onSelect,
}: {
  kind: "snapshot" | "volume";
  scope: MutationScope;
  value: string;
  selectedName?: string | null;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  const [markers, setMarkers] = useState<string[]>([]);
  const marker = markers.at(-1) ?? null;
  const isSnapshot = kind === "snapshot";
  const fieldId = isSnapshot ? "launch-volume-snapshot" : "launch-volume";
  const label = isSnapshot ? "Volume snapshot" : "Boot volume";
  const resource = isSnapshot ? "volume snapshots" : "bootable volumes";
  const query = useQuery({
    queryKey: [
      scope.regionId,
      scope.projectId,
      `nova-boot-${kind}-candidates`,
      marker,
    ],
    queryFn: async () => {
      const result = await (isSnapshot
        ? listNovaBootSnapshotCandidates(scope, marker)
        : listNovaBootVolumeCandidates(scope, marker));
      if (!result.ok) return result;
      const { data } = result;
      return {
        ...result,
        data: {
          choices: "snapshots" in data ? data.snapshots : data.volumes,
          nextMarker: data.nextMarker,
        },
      };
    },
    enabled: Boolean(scope.regionId && scope.projectId),
    retry: false,
  });
  const page = query.data?.ok ? query.data.data : undefined;
  const error = query.isError
    ? `Could not load ${resource}.`
    : query.data && !query.data.ok
      ? query.data.error.message
      : null;
  const choices = page?.choices ?? [];
  const next = page?.nextMarker;
  const selected = choices.find(({ id }) => id === value);

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={fieldId}>{label}</Label>
      <Select
        value={value}
        onValueChange={onSelect}
        disabled={disabled || query.isPending || !choices.length}
      >
        <SelectTrigger id={fieldId} className="w-full">
          <SelectValue
            placeholder={
              query.isPending
                ? `Loading ${resource}`
                : isSnapshot
                  ? "Choose a volume snapshot"
                  : "Choose a bootable volume"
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
              textValue={name ? `${name} ${id}` : id}
              className="py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate">
                  {name || `Unnamed ${kind}`} ({size} GiB)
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
            aria-label={`Previous ${kind} page`}
            title={`Previous ${kind} page`}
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
            aria-label={`Next ${kind} page`}
            title={`Next ${kind} page`}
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
            <RefreshCw /> Retry {kind} list
          </Button>
        </div>
      ) : page && !choices.length ? (
        <p className="text-sm text-muted-foreground">
          No {isSnapshot ? "available snapshots" : "available bootable volumes"}{" "}
          on this page.
        </p>
      ) : null}
    </div>
  );
}
