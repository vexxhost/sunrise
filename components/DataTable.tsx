import {
  ColumnDef,
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  useReactTable,
  RowData,
  type Row,
  type RowSelectionState,
  type Updater,
} from "@tanstack/react-table";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import React from "react";
import { TableEmpty, type TableEmptyDetails } from "./TableEmpty";
import pluralize from "pluralize";
import { Checkbox } from "@/components/ui/checkbox";
import { useColumnVisibility } from "@/hooks/useColumnVisibility";
import { useColumnOrder } from "@/hooks/useColumnOrder";
import {
  matchesTableFilter,
  tableFilterFields,
  tableFilterSuggestions,
  type TableFilter,
  type TableFilterField,
  type TableFilterType,
} from "@/lib/data-table-filters";
import { ensureRequiredDataTableColumn } from "@/lib/data-table-columns";
import {
  clampDataTablePageIndex,
  DATA_TABLE_PAGE_SIZES,
} from "@/lib/data-table-pagination";
import type { ResourceDetailKind } from "@/lib/resource-detail-paths";
import { cn } from "@/lib/utils";
import { DataTableToolbar } from "./DataTable/Toolbar";
import {
  ColumnSortButton,
  DataTableCellValue,
  columnAriaSort,
  isIdColumn,
} from "./DataTable/ColumnPresentation";
import {
  CompactTable,
  tableLayoutClasses,
  type CompactTableLayout,
} from "./DataTable/CompactTable";

const NO_FORCED_VISIBLE_COLUMNS: string[] = [];

declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    label?: string;
    monospace?: boolean;
    fieldType?: TableFilterType;
    filterValue?: (row: TData) => unknown;
    dateDisplay?: "relative" | "age" | "custom";
    visible?: boolean;
    idResourceKind?: ResourceDetailKind;
  }
}

export interface DataTableRowAction<TData> {
  label: string;
  description?: string;
  requiresSingleSelection?: boolean;
  getDisabledReason?: (rows: TData[]) => string | undefined;
  variant?:
    "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  onClick: (rows: TData[], trigger: HTMLButtonElement | null) => void;
  icon?: React.ComponentType<{ className?: string }>;
  isDisabled?: (rows: TData[]) => boolean;
}

interface DataTableBaseProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  additionalFilters?: React.ReactNode;
  serverPageNavigation?: React.ReactNode;
  processServerPageLocally?: boolean;
  selectionScope?: string;
  forceVisibleColumnIds?: string[];
  isRefetching?: boolean;
  refetch?: () => void;
  resourceName: string;
  emptyIcon: React.ComponentType<{ className?: string }>;
  emptyMessage?: string;
  emptyDetails?: TableEmptyDetails;
  onPageRowsChange?: (rows: TData[]) => void;
  compactLayout?: CompactTableLayout<TData>;
  currentRowId?: string;
  filterState?: {
    filters: TableFilter[];
    onChange: (filters: TableFilter[]) => void;
  };
  // Use the source rows when async cell data can change without a new list.
  paginationResetKey?: string | readonly unknown[];
}

type DataTableSelectionProps<TData> =
  | {
      rowActions: DataTableRowAction<TData>[];
      getRowId: (row: TData, index: number) => string;
    }
  | {
      rowActions?: undefined;
      getRowId?: (row: TData, index: number) => string;
    };

type DataTableProps<TData, TValue> = DataTableBaseProps<TData, TValue> &
  DataTableSelectionProps<TData>;

export function DataTable<TData, TValue>({
  columns,
  data,
  additionalFilters,
  serverPageNavigation,
  processServerPageLocally = false,
  selectionScope,
  forceVisibleColumnIds = NO_FORCED_VISIBLE_COLUMNS,
  isRefetching = false,
  refetch,
  resourceName,
  emptyIcon,
  emptyMessage: emptyMessageOverride,
  emptyDetails,
  rowActions = [],
  onPageRowsChange,
  paginationResetKey,
  getRowId,
  compactLayout,
  currentRowId,
  filterState,
}: DataTableProps<TData, TValue>) {
  "use no memo";

  const [localFilters, setLocalFilters] = React.useState<TableFilter[]>([]);
  const filters = filterState?.filters ?? localFilters;
  const setFilters = filterState?.onChange ?? setLocalFilters;
  const serverPages = serverPageNavigation !== undefined;
  const localControls = !serverPages || processServerPageLocally;
  const preserveClientPage = !serverPages && paginationResetKey !== undefined;
  const [selected, setSelected] = React.useState<{
    scope: string | undefined;
    rows: RowSelectionState;
  }>({ scope: selectionScope, rows: {} });
  if (selected.scope !== selectionScope) {
    setSelected({ scope: selectionScope, rows: {} });
  }
  const filterFields = React.useMemo(
    () => tableFilterFields(columns),
    [columns],
  );

  // Build columns array conditionally including checkbox column
  const tableColumns = React.useMemo(() => {
    const cols: ColumnDef<TData, TValue>[] = [];

    // Only add checkbox column if there are row actions
    if (rowActions.length > 0) {
      cols.push({
        id: "select",
        header: ({ table }) => (
          <Checkbox
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && "indeterminate")
            }
            onCheckedChange={(value) =>
              table.toggleAllPageRowsSelected(!!value)
            }
            aria-label="Select all rows on this page"
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label="Select row"
          />
        ),
        enableSorting: false,
        enableHiding: false,
      } as ColumnDef<TData, TValue>);
    }

    cols.push(...ensureRequiredDataTableColumn(columns));
    return cols;
  }, [columns, rowActions.length]);
  const { columnVisibility, setColumnVisibility } = useColumnVisibility(
    tableColumns,
    resourceName,
    forceVisibleColumnIds,
  );
  const { columnOrder, setColumnOrder } = useColumnOrder(
    tableColumns,
    resourceName,
  );

  // TanStack Table returns mutable callbacks by design. This component is
  // explicitly outside React Compiler memoization via "use no memo" above.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns: tableColumns,
    getRowId,
    autoResetPageIndex: preserveClientPage ? false : undefined,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: serverPages,
    manualFiltering: !localControls,
    enableSorting: localControls,
    ...(selectionScope !== undefined && {
      onRowSelectionChange: (update: Updater<RowSelectionState>) => {
        setSelected((current) => ({
          scope: selectionScope,
          rows: typeof update === "function"
            ? update(current.scope === selectionScope ? current.rows : {})
            : update,
        }));
      },
    }),
    getPaginationRowModel: getPaginationRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    // The global predicate already checks all active fields. Let TanStack run it once per row.
    getColumnCanGlobalFilter: (column) => column.id === filterFields[0]?.id,
    globalFilterFn: (row, _, active: TableFilter[]) =>
      active.every((filter) =>
        matchesTableFilter(readFilterValue(row, filter.field.id), filter),
      ),
    getSortedRowModel: getSortedRowModel(),
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    initialState: {
      pagination: {
        pageSize: DATA_TABLE_PAGE_SIZES[0],
      },
    },
    state: {
      columnVisibility,
      columnOrder,
      globalFilter: localControls && filters.length ? filters : undefined,
      ...(selectionScope !== undefined && { rowSelection: selected.rows }),
    },
  });

  function readFilterValue(row: Row<TData>, id: string): unknown {
    const read = table.getColumn(id)?.columnDef.meta?.filterValue;
    return read ? read(row.original) : row.getValue(id);
  }

  function getFilterValues(field: TableFilterField) {
    if (field.type === "boolean") return ["Yes", "No"];
    const values = new Set<string>();
    for (const row of table.getCoreRowModel().flatRows) {
      for (const value of tableFilterSuggestions(
        readFilterValue(row, field.id),
      ))
        values.add(value);
    }
    return Array.from(values).sort((a, b) =>
      field.type === "number"
        ? Number(a) - Number(b)
        : a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }

  const {
    pagination: { pageIndex },
    sorting,
  } = table.getState();
  const pageCount = preserveClientPage ? table.getPageCount() : 0;
  // TanStack may return a new sorting array without changing the order.
  const paginationSortingKey = preserveClientPage
    ? JSON.stringify(sorting)
    : "";
  React.useEffect(() => {
    if (preserveClientPage) table.setPageIndex(0);
  }, [
    filters,
    paginationResetKey,
    paginationSortingKey,
    preserveClientPage,
    table,
  ]);

  React.useEffect(() => {
    if (
      preserveClientPage &&
      clampDataTablePageIndex(pageIndex, pageCount) !== pageIndex
    ) {
      // Use the latest index so a simultaneous filter or sort reset wins.
      table.setPageIndex((index) => clampDataTablePageIndex(index, pageCount));
    }
  }, [pageCount, pageIndex, preserveClientPage, table]);

  const pageRows = table.getRowModel().rows;
  const actionRows = rowActions.length
    ? table.getFilteredSelectedRowModel().rows.map((row) => row.original)
    : [];
  const selection = rowActions.length
    ? {
        rows: actionRows,
        hiddenCount: table.getSelectedRowModel().rows.length - actionRows.length,
        clear: () => table.resetRowSelection(true),
      }
    : undefined;
  const pageRowOriginals = React.useMemo(
    () => pageRows.map((row) => row.original),
    [pageRows],
  );

  React.useEffect(() => {
    onPageRowsChange?.(pageRowOriginals);
  }, [onPageRowsChange, pageRowOriginals]);

  const emptyMessage =
    emptyMessageOverride ?? (localControls && filters.length
      ? serverPages
        ? "No rows on this page match the filters."
        : "No loaded rows match the filters."
      : resourceName
        ? `No ${pluralize(resourceName)} found.`
        : "No results.");

  return (
    <>
      <DataTableToolbar
        table={table}
        additionalFilters={additionalFilters}
        serverPageNavigation={serverPageNavigation}
        filterLabel={serverPages && localControls ? "Filter page" : undefined}
        forceVisibleColumnIds={forceVisibleColumnIds}
        resourceName={resourceName}
        rowActions={rowActions}
        selection={selection}
        isRefetching={isRefetching}
        refetch={refetch}
        filterFields={filterFields}
        filters={filters}
        getFilterValues={getFilterValues}
        onFiltersChange={setFilters}
      />

      <div
        className={cn(
          "rounded-md border",
          (compactLayout || pageRows.length === 0) && "@container/data-table",
        )}
      >
        {compactLayout && (
          <CompactTable
            table={table}
            layout={compactLayout}
            rows={pageRows}
            resourceName={resourceName}
            emptyIcon={emptyIcon}
            emptyMessage={emptyMessage}
            emptyDetails={emptyDetails}
            currentRowId={currentRowId}
          />
        )}
        <Table
          className={
            compactLayout && tableLayoutClasses(compactLayout.breakpoint).full
          }
          aria-label={compactLayout ? pluralize(resourceName) : undefined}
        >
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="hover:bg-transparent">
                {headerGroup.headers.map((header) => {
                  const isIDColumn = isIdColumn(header.column);
                  const isSelectColumn = header.column.id === "select";
                  const canSort = header.column.getCanSort();

                  return (
                    <TableHead
                      key={header.id}
                      colSpan={header.colSpan}
                      scope={header.colSpan > 1 ? "colgroup" : "col"}
                      aria-sort={columnAriaSort(header.column)}
                      className={cn(
                        "border-r last:border-r-0",
                        isIDColumn && "max-w-36",
                        isSelectColumn
                          ? "w-10 min-w-10 max-w-10"
                          : canSort && "px-0",
                      )}
                    >
                      {header.isPlaceholder ? null : isSelectColumn ? (
                        flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )
                      ) : canSort ? (
                        <ColumnSortButton column={header.column}>
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                        </ColumnSortButton>
                      ) : (
                        <div className="py-2">
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                        </div>
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows?.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                  aria-current={row.id === currentRowId || undefined}
                  className={cn(
                    "group/row",
                    row.id === currentRowId && "bg-accent hover:bg-accent",
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const isIDColumn = isIdColumn(cell.column);
                    const isSelectColumn = cell.column.id === "select";
                    const isMonospace =
                      cell.column.columnDef.meta?.monospace || isIDColumn;
                    return (
                      <TableCell
                        key={cell.id}
                        className={cn(
                          isMonospace && "font-mono",
                          isIDColumn && "max-w-36",
                          isSelectColumn && "w-10 min-w-10 max-w-10",
                        )}
                      >
                        <DataTableCellValue cell={cell} />
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))
            ) : (
              <TableEmpty
                columns={table.getVisibleLeafColumns().length}
                message={emptyMessage}
                icon={emptyIcon}
                {...emptyDetails}
              />
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
