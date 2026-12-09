"use client";

import { useId } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const manualNetworkGrantTarget = "custom";

export function NetworkGrantTargetPicker({
  candidates,
  disabled,
  invalid,
  manualId,
  selection,
  onManualIdChange,
  onSelectionChange,
}: {
  candidates: readonly { id: string; name: string }[];
  disabled: boolean;
  invalid: boolean;
  manualId: string;
  selection: string;
  onManualIdChange: (value: string) => void;
  onSelectionChange: (value: string) => void;
}) {
  const field = useId();
  return (
    <div className="min-w-0 space-y-3">
      {candidates.length ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${field}-project`}>Target project</Label>
          <Select
            value={selection}
            onValueChange={onSelectionChange}
            disabled={disabled}
          >
            <SelectTrigger id={`${field}-project`} className="w-full">
              <SelectValue placeholder="Select a project" />
            </SelectTrigger>
            <SelectContent className="w-[var(--radix-select-trigger-width)]">
              {candidates.map(({ id, name }) => (
                <SelectItem
                  className="[&>span:last-child]:min-w-0"
                  key={id}
                  value={id}
                >
                  <span className="block truncate" title={`${name} (${id})`}>
                    {name} ({id.slice(0, 8)})
                  </span>
                </SelectItem>
              ))}
              <SelectItem value={manualNetworkGrantTarget}>
                Enter project ID
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {!candidates.length || selection === manualNetworkGrantTarget ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${field}-id`}>Target project ID</Label>
          <Input
            id={`${field}-id`}
            value={manualId}
            className="font-mono"
            disabled={disabled}
            aria-invalid={invalid}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onManualIdChange(event.target.value)}
          />
        </div>
      ) : null}
    </div>
  );
}
