"use client";

import { useId, useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  MAX_VOLUME_METADATA_ENTRIES,
  MAX_VOLUME_METADATA_LENGTH,
  type VolumeMetadataEntry,
} from "@/lib/openstack/cinder-volume-metadata";

export type VolumeMetadataRow = VolumeMetadataEntry & { id: number };
export type VolumeMetadataIssue = {
  index?: number;
  field?: "key" | "value";
  message: string;
};

export function focusVolumeMetadataIssue(
  form: HTMLFormElement,
  { message, path: [index, field] }: { message: string; path: PropertyKey[] },
): VolumeMetadataIssue {
  if (typeof index === "number" && (field === "key" || field === "value")) {
    form
      .querySelector<HTMLInputElement>(
        `[data-volume-metadata-${field}="${index}"]`,
      )
      ?.focus();
    return { index, field, message };
  }
  return { message };
}

export function VolumeMetadataFields({
  rows,
  onChange,
  issue,
  disabled,
}: {
  rows: VolumeMetadataRow[];
  onChange: (rows: VolumeMetadataRow[]) => void;
  issue: VolumeMetadataIssue | null;
  disabled: boolean;
}) {
  const errorId = useId();
  const nextId = useRef(
    rows.reduce((next, row) => Math.max(next, row.id + 1), 0),
  );
  const pendingFocus = useRef<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  function addRow() {
    const id = nextId.current++;
    pendingFocus.current = id;
    onChange([...rows, { id, key: "", value: "" }]);
  }

  function updateRow(id: number, patch: Partial<VolumeMetadataEntry>) {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function removeRow(index: number) {
    const next = rows[index + 1] ?? rows[index - 1];
    if (next) pendingFocus.current = next.id;
    else addButton.current?.focus();
    onChange(rows.filter((_, position) => position !== index));
  }

  return (
    <fieldset className="min-w-0 space-y-2 border-t pt-3" disabled={disabled}>
      <legend className="sr-only">Metadata</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span aria-hidden="true" className="text-sm font-medium">
          Metadata
        </span>
        <Button
          ref={addButton}
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || rows.length >= MAX_VOLUME_METADATA_ENTRIES}
          onClick={addRow}
        >
          <Plus aria-hidden />
          Add metadata
        </Button>
      </div>
      {rows.length ? (
        <div className="max-h-44 space-y-2 overflow-y-auto overscroll-contain p-1">
          {rows.map((row, index) => {
            const invalidKey = issue?.index === index && issue.field === "key";
            const invalidValue =
              issue?.index === index && issue.field === "value";
            return (
              <div
                key={row.id}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2"
              >
                <Input
                  ref={(input) => {
                    if (input && pendingFocus.current === row.id) {
                      pendingFocus.current = null;
                      input.focus();
                    }
                  }}
                  data-volume-metadata-key={index}
                  aria-label={`Metadata key ${index + 1}`}
                  aria-invalid={invalidKey || undefined}
                  aria-describedby={invalidKey ? errorId : undefined}
                  placeholder="Key"
                  maxLength={MAX_VOLUME_METADATA_LENGTH}
                  value={row.key}
                  onChange={(event) =>
                    updateRow(row.id, { key: event.target.value })
                  }
                />
                <Input
                  data-volume-metadata-value={index}
                  aria-label={`Metadata value ${index + 1}`}
                  aria-invalid={invalidValue || undefined}
                  aria-describedby={invalidValue ? errorId : undefined}
                  placeholder="Value"
                  maxLength={MAX_VOLUME_METADATA_LENGTH}
                  value={row.value}
                  onChange={(event) =>
                    updateRow(row.id, { value: event.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  tone="danger"
                  size="icon"
                  aria-label={`Remove metadata entry ${index + 1}`}
                  title="Remove metadata entry"
                  onClick={() => removeRow(index)}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            );
          })}
        </div>
      ) : null}
      {issue ? (
        <p
          id={errorId}
          role="alert"
          className="text-sm text-destructive wrap-anywhere"
        >
          {issue.message}
        </p>
      ) : null}
    </fieldset>
  );
}
