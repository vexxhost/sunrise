"use client";

import { RefreshCw } from "lucide-react";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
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
import type { AttachmentChoicePages } from "@/hooks/queries/useAttachmentChoicePages";

export function AttachmentResourcePicker<Row extends { id: string }>({
  id,
  kind,
  pages,
  disabled,
  optionLabel,
  onSelect,
}: {
  id: string;
  kind: "volume" | "instance";
  pages: AttachmentChoicePages<Row>;
  disabled?: boolean;
  optionLabel: (row: Row) => string;
  onSelect: () => void;
}) {
  const label = kind === "volume" ? "Volume" : "Instance";
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={pages.labelRow?.id ?? ""}
        onValueChange={(value) => {
          pages.select(value);
          onSelect();
        }}
        disabled={disabled || !pages.ready || !pages.choices.length}
      >
        <SelectTrigger id={id} className="w-full min-w-0">
          <SelectValue
            placeholder={
              pages.loading
                ? `Loading ${kind}s`
                : `Choose ${kind === "volume" ? "a" : "an"} ${kind}`
            }
          >
            {pages.labelRow ? (
              <span className="block min-w-0 truncate">
                {optionLabel(pages.labelRow)}
              </span>
            ) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {pages.choices.map((row) => (
            <SelectItem
              key={row.id}
              value={row.id}
              textValue={`${optionLabel(row)} ${row.id}`}
            >
              <span className="flex min-w-0 max-w-[min(34rem,calc(100vw-6rem))] flex-col">
                <span className="truncate">{optionLabel(row)}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {row.id}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {pages.pageNumber > 1 || pages.hasNext ? (
        <div className="flex justify-end">
          <CursorPageNavigation
            label={`${label} pages`}
            resource={kind}
            pageNumber={pages.pageNumber}
            canNext={pages.canNext}
            disabled={disabled}
            onPrevious={pages.previous}
            onNext={pages.next}
          />
        </div>
      ) : null}
      {pages.failed ? (
        <MutationAlert>
          <p>Could not load {kind}s.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={disabled}
            loading={pages.loading}
            onClick={pages.retry}
          >
            <RefreshCw />
            Retry {kind} list
          </Button>
        </MutationAlert>
      ) : pages.ready && !pages.choices.length ? (
        <p className="text-sm text-muted-foreground">
          No eligible {kind}s on this page.
        </p>
      ) : null}
      {pages.selectionUnavailable ? (
        <p className="text-sm text-muted-foreground">
          The selected {kind} is no longer available for this attachment.
        </p>
      ) : null}
    </div>
  );
}
