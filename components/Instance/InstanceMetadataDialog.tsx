"use client";

import { useRef, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { replaceServerMetadataAction } from "@/lib/openstack/nova-actions";
import type { Server } from "@/types/openstack";

type MetadataEntry = { id: number; key: string; value: string };

export function InstanceMetadataDialog({
  onClose,
  onCloseAutoFocus,
  onComplete,
  projectId,
  regionId,
  server,
}: {
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onComplete: () => Promise<void>;
  projectId: string;
  regionId: string;
  server: Server;
}) {
  const [metadata, setMetadata] = useState<MetadataEntry[]>(() =>
    Object.entries(server.metadata ?? {}).map(([key, value], id) => ({
      id,
      key,
      value,
    })),
  );
  const nextId = useRef(metadata.length);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function updateEntry(
    id: number,
    patch: Partial<Pick<MetadataEntry, "key" | "value">>,
  ) {
    setMetadata((current) =>
      current.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    );
  }

  function save() {
    if (pending) return;
    const entries = metadata
      .map(({ key, value }) => [key.trim(), value] as const)
      .filter(([key]) => key);
    const keys = new Set<string>();
    for (const [key] of entries) {
      if (keys.has(key)) {
        setError(`Metadata key ${key} is duplicated.`);
        return;
      }
      keys.add(key);
    }

    startTransition(async () => {
      setError(null);
      const result = await replaceServerMetadataAction(
        { projectId, regionId },
        server.id,
        Object.fromEntries(entries),
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>Edit metadata</DialogTitle>
          <DialogDescription>
            Replace the metadata exposed to the instance metadata service.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
          {metadata.map((entry) => (
            <div
              key={entry.id}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2"
            >
              <Input
                aria-label="Metadata key"
                maxLength={255}
                placeholder="Key"
                value={entry.key}
                disabled={pending}
                onChange={(event) =>
                  updateEntry(entry.id, { key: event.target.value })
                }
              />
              <Input
                aria-label="Metadata value"
                maxLength={255}
                placeholder="Value"
                value={entry.value}
                disabled={pending}
                onChange={(event) =>
                  updateEntry(entry.id, { value: event.target.value })
                }
              />
              <Button
                type="button"
                variant="ghost"
                tone="danger"
                size="icon"
                aria-label="Remove metadata"
                disabled={pending}
                onClick={() =>
                  setMetadata((current) =>
                    current.filter((item) => item.id !== entry.id),
                  )
                }
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              const id = nextId.current++;
              setMetadata((current) => [
                ...current,
                { id, key: "", value: "" },
              ]);
            }}
          >
            Add metadata
          </Button>
        </div>
        {error ? <MutationAlert>{error}</MutationAlert> : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={pending}
          >
            Cancel
          </Button>
          <Button type="button" onClick={save} loading={pending}>
            {pending ? "Saving" : "Save metadata"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
