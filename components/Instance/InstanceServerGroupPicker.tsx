"use client";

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
import type { NovaServerGroup } from "@/lib/openstack/nova-server-group-actions";
import { novaServerGroupPolicyLabel } from "@/lib/openstack/nova-server-groups";

type Props = {
  groups: readonly NovaServerGroup[];
  selected?: NovaServerGroup;
  value: string;
  onChange: (id: string) => void;
  loading: boolean;
  refreshing: boolean;
  error?: string;
  onRetry: () => void;
  disabled?: boolean;
};

export function InstanceServerGroupPicker({
  groups,
  selected,
  value,
  onChange,
  loading,
  refreshing,
  error,
  onRetry,
  disabled,
}: Props) {
  const names = new Map<string, number>();
  for (const { name } of groups) names.set(name, (names.get(name) ?? 0) + 1);
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor="launch-server-group">Server group</Label>
      <Select
        value={value || "none"}
        onValueChange={(id) => onChange(id === "none" ? "" : id)}
        disabled={disabled}
      >
        <SelectTrigger id="launch-server-group">
          <SelectValue>
            {selected?.name ??
              (value ? "Selected group unavailable" : "No server group")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
          <SelectItem value="none">No server group</SelectItem>
          {[...groups]
            .sort(
              (a, b) =>
                a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
            )
            .map(({ id, name, policy, members }) => (
              <SelectItem
                key={id}
                value={id}
                textValue={name}
                title={name}
                className="py-2 [&>span:last-child]:min-w-0"
              >
                <span className="block truncate">{name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {novaServerGroupPolicyLabel(policy)}
                  {" \u00b7 "}
                  {members.length} {members.length === 1 ? "member" : "members"}
                  {(names.get(name) ?? 0) > 1
                    ? ` \u00b7 ${id.slice(0, 8)}`
                    : null}
                </span>
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      {error ? (
        <div className="space-y-2">
          <MutationAlert>{error}</MutationAlert>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={refreshing}
            disabled={disabled}
            onClick={onRetry}
          >
            <RefreshCw /> Retry server groups
          </Button>
        </div>
      ) : loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading server groups...
        </p>
      ) : value && !selected ? (
        <MutationAlert>
          The selected server group is no longer available.
        </MutationAlert>
      ) : !groups.length ? (
        <p className="text-sm text-muted-foreground">
          No server groups in this project.
        </p>
      ) : null}
    </div>
  );
}
