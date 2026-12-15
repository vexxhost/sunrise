"use client";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { useId, useRef } from "react";
import { RefreshCw, Filter as FilterIcon, ChevronDown } from "lucide-react";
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

interface DataTableToolbarProps<TData> {
  table?: Table<TData>;
  additionalFilters?: React.ReactNode;
  serverPageNavigation?: React.ReactNode;
  filterLabel?: string;
  forceVisibleColumnIds?: string[];
  resourceName: string;
  rowActions?: DataTableRowAction<TData>[];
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
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={rowActionsTrigger}
                  variant="outline"
                  size="lg"
                  disabled={
                    !hasTable ||
                    (hasTable &&
                      table.getFilteredSelectedRowModel().rows.length === 0)
                  }
                >
                  Actions
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {rowActions.map((action, index) => {
                  const Icon = action.icon;
                  const descriptionId = action.description
                    ? `${actionId}-action-${index}`
                    : undefined;
                  const selectedRows = hasTable
                    ? table
                        .getFilteredSelectedRowModel()
                        .rows.map((row) => row.original)
                    : [];
                  return (
                    <DropdownMenuItem
                      key={index}
                      aria-label={action.description ? action.label : undefined}
                      aria-describedby={descriptionId}
                      textValue={action.description ? action.label : undefined}
                      variant={
                        action.variant === "destructive"
                          ? "destructive"
                          : "default"
                      }
                      disabled={action.isDisabled?.(selectedRows) ?? false}
                      onClick={() => {
                        if (hasTable) {
                          action.onClick(
                            selectedRows,
                            rowActionsTrigger.current,
                          );
                        }
                      }}
                      className={
                        action.description
                          ? "cursor-pointer items-start [&_svg]:mt-0.5"
                          : "gap-2 cursor-pointer"
                      }
                    >
                      {Icon && <Icon aria-hidden className="h-4 w-4" />}
                      {action.description ? (
                        <span className="block min-w-0">
                          <span className="block">{action.label}</span>
                          <span
                            id={descriptionId}
                            className="mt-0.5 block max-w-56 wrap-anywhere text-xs leading-snug text-muted-foreground"
                          >
                            {action.description}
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
