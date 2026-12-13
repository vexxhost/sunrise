import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { tableFilterOptions, type TableFilter } from "@/lib/data-table-filters";

export function ActiveTableFilters({
  filters,
  onChange,
  focusTrigger,
}: {
  filters: TableFilter[];
  onChange: (filters: TableFilter[]) => void;
  focusTrigger: () => void;
}) {
  if (!filters.length) return null;

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2"
      role="group"
      aria-label="Filters on loaded rows"
    >
      <span className="text-xs font-medium text-muted-foreground" aria-hidden="true">
        Loaded rows
      </span>
      <ul className="flex min-w-0 max-w-full flex-wrap gap-2">
        {filters.map((filter) => {
          const label = `${filter.field.label} ${tableFilterOptions(filter.field.type)[filter.operator]} "${filter.value}"`;
          return (
            <li className="min-w-0 max-w-full" key={filter.id}>
              <Badge
                variant="secondary"
                className="min-h-8 max-w-full gap-1 overflow-visible rounded-md py-0 pr-0.5 pl-2 whitespace-normal"
              >
                <span className="min-w-0 text-xs wrap-anywhere">{label}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={`Remove filter: ${label}`}
                  onClick={(event) => {
                    const chip = event.currentTarget.closest("li");
                    const neighbor =
                      chip?.nextElementSibling ?? chip?.previousElementSibling;
                    const nextButton = neighbor?.querySelector("button");
                    if (nextButton) nextButton.focus();
                    else focusTrigger();
                    onChange(filters.filter(({ id }) => id !== filter.id));
                  }}
                >
                  <X />
                </Button>
              </Badge>
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          focusTrigger();
          onChange([]);
        }}
      >
        Clear filters
      </Button>
    </div>
  );
}
