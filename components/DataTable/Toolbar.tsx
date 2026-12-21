"use client";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { useId, useRef } from "react";
import { RefreshCw, Filter as FilterIcon, ChevronDown, X } from "lucide-react";
import { FilterBuilder } from "./FilterBuilder";
import { ActiveTableFilters } from "./ActiveFilters";
import type { TableFilter, TableFilterField } from "@/lib/data-table-filters";
import { DataTablePagination } from "./Pagination";
import { DataTableDialog } from "@/components/DataTableDialog";
import { Table } from "@tanstack/react-table";
import { DataTableRowAction } from "@/components/DataTable";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DataTableDialogButton } from "./Dialog";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface DataTableToolbarProps<TData> {
  table?: Table<TData>;
  additionalFilters?: React.ReactNode;
  serverPageNavigation?: React.ReactNode;
  filterLabel?: string;
  forceVisibleColumnIds?: string[];
  resourceName: string;
  rowActions?: DataTableRowAction<TData>[];
  selection?: { rows: TData[]; hiddenCount: number; clear: () => void };
  isRefetching?: boolean;
  refetch?: () => void;
  filterFields?: TableFilterField[];
  filters?: TableFilter[];
  getFilterValues?: (field: TableFilterField) => string[];
  onFiltersChange?: (filters: TableFilter[]) => void;
}

export function DataTableToolbar<TData>({
  table,
  additionalFilters,
  serverPageNavigation,
  filterLabel,
  forceVisibleColumnIds = [],
  resourceName,
  rowActions = [],
  selection,
  isRefetching = false,
  refetch,
  filterFields = [],
  filters = [],
  getFilterValues,
  onFiltersChange,
}: DataTableToolbarProps<TData>) {
  const hasTable = !!table;
  const isHydrated = useIsHydrated();
  const showRefetching = isHydrated && isRefetching;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const rowActionsTrigger = useRef<HTMLButtonElement>(null);
  const actionId = useId();
  const selectedRows = selection?.rows ?? [];
  const hiddenCount = selection?.hiddenCount ?? 0;
  const canClear = selectedRows.length > 0 || hiddenCount > 0;
  const filterControls =
    hasTable &&
    (serverPageNavigation === undefined || filterLabel !== undefined) &&
    filterFields.length > 0 &&
    getFilterValues &&
    onFiltersChange
      ? { getFilterValues, onFiltersChange }
      : null;

  return (
    <div className="min-w-0 space-y-2 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {filterControls ? (
            <FilterBuilder
              fields={filterFields}
              filters={filters}
              getValues={filterControls.getFilterValues}
              onFiltersChange={filterControls.onFiltersChange}
              triggerRef={triggerRef}
              label={filterLabel}
            />
          ) : !hasTable && serverPageNavigation === undefined ? (
            <Button variant="outline" disabled size="lg">
              <FilterIcon className="mr-1 h-3 w-3" />
              Filter
            </Button>
          ) : null}
          {additionalFilters}
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {serverPageNavigation !== undefined
            ? serverPageNavigation
            : hasTable && <DataTablePagination table={table} />}

          {rowActions.length > 0 && (
            <div className="flex items-center gap-1">
              <div
                role="status"
                aria-atomic="true"
                className="w-24 text-right text-xs leading-tight tabular-nums text-muted-foreground"
              >
                <div>{selectedRows.length} selected</div>
                {hiddenCount > 0 && (
                  <div>
                    {hiddenCount} hidden<span className="sr-only"> by filters</span>
                  </div>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Clear selection"
                    aria-disabled={!canClear}
                    tabIndex={canClear ? 0 : -1}
                    onClick={() => {
                      if (canClear) selection?.clear();
                    }}
                    className="shrink-0 text-muted-foreground aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
                  >
                    <X aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Clear selection</TooltipContent>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={rowActionsTrigger}
                    variant="outline"
                    size="lg"
                    disabled={selectedRows.length === 0}
                  >
                    Actions
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {rowActions.map((action, index) => {
                    const Icon = action.icon;
                    const unavailable = selectedRows.length === 0;
                    const reason = unavailable
                      ? undefined
                      : action.requiresSingleSelection && selectedRows.length !== 1
                        ? `Select one ${resourceName}.`
                        : action.getDisabledReason?.(selectedRows);
                    const disabled = unavailable || Boolean(reason) ||
                      (action.isDisabled?.(selectedRows) ?? false);
                    const description = reason ?? action.description;
                    const descriptionId = description
                      ? `${actionId}-action-${index}`
                      : undefined;
                    // Keep explained actions in the arrow-key order so their reason is announced.
                    return (
                      <DropdownMenuItem
                        key={index}
                        aria-label={description ? action.label : undefined}
                        aria-describedby={descriptionId}
                        textValue={action.label}
                        variant={
                          !reason && action.variant === "destructive"
                            ? "destructive"
                            : "default"
                        }
                        disabled={disabled && !reason}
                        aria-disabled={disabled || undefined}
                        onSelect={(event) => {
                          if (disabled) {
                            event.preventDefault();
                            return;
                          }
                          action.onClick(selectedRows, rowActionsTrigger.current);
                        }}
                        className={cn(
                          reason ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer",
                          description && "items-start [&_svg]:mt-0.5",
                        )}
                      >
                        {Icon && <Icon aria-hidden className="h-4 w-4" />}
                        {description ? (
                          <span className="block min-w-0">
                            <span className="block">{action.label}</span>
                            <span
                              id={descriptionId}
                              className="mt-0.5 block max-w-56 wrap-anywhere text-xs leading-snug text-muted-foreground"
                            >
                              {description}
                            </span>
                          </span>
                        ) : (
                          action.label
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}

          <ButtonGroup>
            <Button
              variant="outline"
              size="lg"
              onClick={refetch}
              disabled={!hasTable}
              loading={showRefetching}
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </Button>
            {table ? (
              <DataTableDialog
                table={table}
                resourceName={resourceName}
                forceVisibleColumnIds={forceVisibleColumnIds}
              />
            ) : (
              <DataTableDialogButton disabled={true} />
            )}
          </ButtonGroup>
        </div>
      </div>
      {filterControls && (
        <ActiveTableFilters
          filters={filters}
          onChange={filterControls.onFiltersChange}
          focusTrigger={() => triggerRef.current?.focus()}
        />
      )}
    </div>
  );
}
