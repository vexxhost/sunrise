"use client";

import { useRef } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { PortSecurityGroupChoice } from "@/lib/openstack/neutron-policy-resource-choices";
import {
  portSecurityGroupKey,
  unresolvedPortSecurityGroupIds,
} from "@/lib/openstack/neutron-port-security-draft";
import { NetworkPickerLabel } from "./NetworkPickerLabel";

export function PortSecurityGroupPicker({
  groups,
  selection,
  loading,
  failed,
  retrying,
  disabled,
  allowRemovingUnavailableSelections = false,
  onChange,
  onRetry,
}: {
  groups: PortSecurityGroupChoice[];
  selection: string[];
  loading: boolean;
  failed: boolean;
  retrying: boolean;
  disabled: boolean;
  allowRemovingUnavailableSelections?: boolean;
  onChange: (id: string, checked: boolean) => void;
  onRetry: () => void;
}) {
  const legend = useRef<HTMLLegendElement>(null);
  const selected = new Set(selection.map(portSecurityGroupKey));
  const unresolved = unresolvedPortSecurityGroupIds(groups, selection);
  const unavailable = loading || failed;
  const removeUnavailableSelection = (id: string) => {
    legend.current?.focus({ preventScroll: true });
    onChange(id, false);
  };
  const status = failed
    ? "Could not load security groups."
    : loading
      ? "Loading security groups..."
      : !groups.length
        ? "No security groups available."
        : null;

  return (
    <fieldset className="@container/security-picker min-w-0 space-y-2 sm:col-span-2">
      <legend ref={legend} tabIndex={-1} className="text-sm font-medium">
        Security groups
      </legend>
      {status && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-xs text-muted-foreground">
            {status}
          </p>
          {failed && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              loading={retrying}
              onClick={() => {
                legend.current?.focus({ preventScroll: true });
                onRetry();
              }}
            >
              <RefreshCw className="size-4" />
              Retry
            </Button>
          )}
        </div>
      )}
      {(unresolved.length > 0 || groups.length > 0) && (
        <div className="grid max-h-40 min-w-0 gap-2 overflow-y-auto rounded-md border p-3 @min-[29rem]/security-picker:grid-cols-2">
          {unresolved.map((id) => (
            <label
              key={portSecurityGroupKey(id)}
              className="flex min-w-0 items-start gap-2 text-sm"
            >
              <Checkbox
                checked
                disabled={disabled || !allowRemovingUnavailableSelections}
                className="mt-1"
                aria-label={`Unresolved selected security group ${id}`}
                onCheckedChange={() => removeUnavailableSelection(id)}
              />
              <span className="min-w-0">
                <span className="block font-mono text-xs wrap-anywhere">
                  {id}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {loading
                    ? "Looking up group..."
                    : failed
                      ? "Name unavailable"
                      : "Not in current catalog"}
                </span>
              </span>
            </label>
          ))}
          {groups.map((group) => {
            const key = portSecurityGroupKey(group.id);
            const checked = selected.has(key);
            return (
              <label
                key={key}
                className="flex min-w-0 items-start gap-2 text-sm"
              >
                <Checkbox
                  checked={checked}
                  disabled={
                    disabled ||
                    (unavailable &&
                      !(allowRemovingUnavailableSelections && checked))
                  }
                  className="mt-1"
                  onCheckedChange={(value) =>
                    unavailable && value === false
                      ? removeUnavailableSelection(group.id)
                      : onChange(group.id, value === true)
                  }
                />
                <NetworkPickerLabel
                  network={group}
                  unnamed="Unnamed security group"
                />
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
