"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CursorPageNavigation({
  label,
  resource,
  pageNumber,
  canNext,
  disabled = false,
  onPrevious,
  onNext,
}: {
  label: string;
  resource: string;
  pageNumber: number;
  canNext: boolean;
  disabled?: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <nav aria-label={label} className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        aria-label={`Previous ${resource} page`}
        aria-disabled={disabled || pageNumber === 1}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!disabled && pageNumber > 1) onPrevious();
        }}
      >
        <ChevronLeft aria-hidden />
        <span className="hidden sm:inline">Previous</span>
      </Button>
      <span
        className="min-w-8 whitespace-nowrap text-center text-sm tabular-nums"
        aria-live="polite"
      >
        <span className="sr-only">Page </span>
        {pageNumber}
      </span>
      <Button
        type="button"
        variant="ghost"
        aria-label={`Next ${resource} page`}
        aria-disabled={disabled || !canNext}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!disabled && canNext) onNext();
        }}
      >
        <ChevronRight aria-hidden />
        <span className="hidden sm:inline">Next</span>
      </Button>
    </nav>
  );
}
