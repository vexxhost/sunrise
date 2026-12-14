"use client";

import { Upload } from "lucide-react";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { importDesignateZoneAction } from "@/lib/openstack/designate-actions";
import {
  MAX_ZONE_IMPORT_BYTES,
  zoneImportInputError,
  zoneImportSizeError,
} from "@/lib/openstack/designate-import-input";
import type { DesignateZoneImport } from "@/lib/openstack/designate-import-server";
import type { DesignateScope } from "@/lib/openstack/designate-server";

const unknownOutcome =
  "Could not confirm submission. Check the imports list before submitting this zone file again.";

export function DesignateZoneImportAction({
  scope,
  onSubmitted,
  getFocusFallback,
}: {
  scope: DesignateScope;
  onSubmitted: (task?: DesignateZoneImport) => void;
  getFocusFallback: () => HTMLElement | null;
}) {
  const { registerOperation } = useOperations();
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const formId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [zonefile, setZonefile] = useState("");
  const [filename, setFilename] = useState<string>();
  const [error, setError] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const [reading, setReading] = useState(false);
  const [pending, start] = useTransition();
  const busy = reading || pending;

  function changeOpen(next: boolean) {
    if (busy) return;
    if (next) {
      setZonefile("");
      setFilename(undefined);
      setError(undefined);
      setUncertain(false);
    }
    setOpen(next);
  }

  async function loadFile(file: File) {
    setZonefile("");
    setFilename(undefined);
    setError(undefined);
    if (file.size > MAX_ZONE_IMPORT_BYTES) {
      setError(zoneImportSizeError);
      return;
    }
    setReading(true);
    try {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      setZonefile(content);
      setFilename(file.name);
      setError(zoneImportInputError(content));
    } catch {
      setError("Could not read the file as UTF-8 text.");
    } finally {
      setReading(false);
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || uncertain) return;
    const inputError = zoneImportInputError(zonefile);
    setError(inputError);
    if (inputError) return;
    start(async () => {
      try {
        const result = await importDesignateZoneAction(scope, zonefile);
        if (result.ok) {
          if (result.scope.regionId) {
            registerOperation({
              kind: "dns-zone-import",
              scope: {
                projectId: result.scope.projectId,
                regionId: result.scope.regionId,
              },
              resourceId: result.data.id,
              name: filename?.slice(0, 255) || "Pasted zone file",
              requestId: result.requestId,
            });
          }
          onSubmitted(result.data);
          setOpen(false);
          return;
        }
        if (!result.submissionUnknown) {
          setError(result.error.message);
          return;
        }
      } catch {
        // A transport failure does not tell us whether Designate started the task.
      }
      setUncertain(true);
      setError(unknownOutcome);
      onSubmitted();
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button ref={triggerRef} type="button">
          <Upload /> Import zone
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!busy}
      >
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Import zone</DialogTitle>
            <DialogDescription>
              Creates a new primary zone. Existing zones are not overwritten.
              Designate supplies the zone apex nameservers.
            </DialogDescription>
          </DialogHeader>
          <div
            role="group"
            aria-labelledby={`${formId}-file-label`}
            className="space-y-1.5"
          >
            <Label id={`${formId}-file-label`} asChild>
              <span>Zone file</span>
            </Label>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              disabled={busy || uncertain}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void loadFile(file);
              }}
            />
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy || uncertain}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload /> Choose file
              </Button>
              <span
                aria-live="polite"
                title={filename}
                className="min-w-0 truncate text-sm text-muted-foreground"
              >
                {filename}
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${formId}-contents`}>Zone file contents</Label>
            <Textarea
              id={`${formId}-contents`}
              className="h-52 max-w-full resize-y font-mono [overflow-wrap:anywhere]"
              placeholder="$ORIGIN example.org."
              aria-describedby={`${formId}-format`}
              disabled={busy || uncertain}
              spellCheck={false}
              autoCapitalize="none"
              value={zonefile}
              onChange={(event) => {
                setZonefile(event.target.value);
                setFilename(undefined);
                setError(undefined);
              }}
            />
            <p
              id={`${formId}-format`}
              className="text-sm text-muted-foreground"
            >
              UTF-8 zone file, up to 256 KiB. Include an origin and SOA record.
            </p>
          </div>
          {error && <MutationAlert>{error}</MutationAlert>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => changeOpen(false)}
            >
              {uncertain ? "Close" : "Cancel"}
            </Button>
            <Button
              type="submit"
              disabled={reading || uncertain || !zonefile.trim()}
              loading={pending}
            >
              <Upload /> Import zone
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
