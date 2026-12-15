import { useId, useState, type ComponentType } from "react";
import {
  flexRender,
  type Row,
  type Table as TableModel,
} from "@tanstack/react-table";
import { ChevronDown } from "lucide-react";
import pluralize from "pluralize";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableEmpty, type TableEmptyDetails } from "@/components/TableEmpty";
import { cn } from "@/lib/utils";
import {
  ColumnSortButton,
  DataTableCellValue,
  columnAriaSort,
} from "./ColumnPresentation";

export function tableLayoutClasses(breakpoint?: "wide") {
  return breakpoint === "wide"
    ? {
        compact: "@min-[64rem]/data-table:hidden",
        full: "@max-[64rem]/data-table:hidden",
      }
    : {
        compact: "@min-[44rem]/data-table:hidden",
        full: "@max-[44rem]/data-table:hidden",
      };
}

export type CompactTableLayout<TData> = {
  breakpoint?: "wide";
  primary: { id: string; label: string; includeInDetails?: boolean };
  secondary: { id: string; label: string; widthClassName?: string };
  getRowLabel: (row: TData) => string;
  getRowAnchor?: (row: TData) => string;
  defaultExpandedRowId?: string;
  fullWidthDetails?: readonly string[];
};

export function compactTableAnchor(id: string) {
  return `compact-${id}`;
}

function CompactRow<TData>({
  row,
  layout,
  selectable,
  current,
}: {
  row: Row<TData>;
  layout: CompactTableLayout<TData>;
  selectable: boolean;
  current: boolean;
}) {
  "use no memo";

  const [expanded, setExpanded] = useState(
    row.id === layout.defaultExpandedRowId,
  );
  const detailsId = useId();
  const allCells = row.getAllCells();
  const selection = allCells.find((cell) => cell.column.id === "select");
  const primary = allCells.find((cell) => cell.column.id === layout.primary.id);
  const secondary = allCells.find(
    (cell) => cell.column.id === layout.secondary.id,
  );
  const secondaryDetails = row
    .getVisibleCells()
    .filter(
      (cell) => cell !== selection && cell !== primary && cell !== secondary,
    );
  const details =
    layout.primary.includeInDetails && primary
      ? [primary, ...secondaryDetails]
      : secondaryDetails;
  const selected = row.getIsSelected() ? "selected" : undefined;
  const detailLabel = `Details for ${layout.getRowLabel(row.original)}`;
  const anchor = layout.getRowAnchor?.(row.original);

  return (
    <>
      <TableRow
        data-state={selected}
        id={anchor && compactTableAnchor(anchor)}
        aria-current={current || undefined}
        tabIndex={current ? -1 : undefined}
        className={cn(
          anchor && "scroll-mt-24",
          current && "scroll-mt-24 bg-accent hover:bg-accent",
        )}
      >
        {selectable && (
          <TableCell className="px-2">
            {selection && <DataTableCellValue cell={selection} />}
          </TableCell>
        )}
        <TableCell
          className="px-1.5 whitespace-normal wrap-anywhere"
          data-compact-preview={
            layout.primary.includeInDetails ? "true" : undefined
          }
        >
          {primary && <DataTableCellValue cell={primary} />}
        </TableCell>
        <TableCell className="px-1.5 whitespace-normal wrap-anywhere">
          {secondary && <DataTableCellValue cell={secondary} />}
        </TableCell>
        <TableCell className="px-0.5">
          {details.length > 0 && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={detailsId}
              aria-label={detailLabel}
              title={detailLabel}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronDown className={cn(expanded && "rotate-180")} />
            </Button>
          )}
        </TableCell>
      </TableRow>
      {details.length > 0 && (
        <TableRow
          id={detailsId}
          hidden={!expanded}
          data-state={selected}
          className="bg-muted/25 hover:bg-muted/25"
        >
          <TableCell
            colSpan={selectable ? 4 : 3}
            className="p-3 whitespace-normal"
          >
            {expanded && (
              <dl className="grid gap-3 @min-[26rem]/data-table:grid-cols-2">
                {details.map((cell) => {
                  const { header, meta } = cell.column.columnDef;
                  return (
                    <div
                      className={cn(
                        "min-w-0",
                        (cell === primary ||
                          layout.fullWidthDetails?.includes(cell.column.id)) &&
                          "col-span-full",
                      )}
                      key={cell.id}
                    >
                      <dt className="text-xs font-medium text-muted-foreground">
                        {meta?.label ??
                          (typeof header === "string"
                            ? header
                            : cell.column.id)}
                      </dt>
                      <dd className="mt-1 min-w-0 wrap-anywhere">
                        <DataTableCellValue cell={cell} wrapId />
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

export function CompactTable<TData>({
  table,
  layout,
  rows,
  resourceName,
  emptyIcon,
  emptyMessage,
  emptyDetails,
  currentRowId,
}: {
  table: TableModel<TData>;
  layout: CompactTableLayout<TData>;
  rows: Row<TData>[];
  resourceName: string;
  emptyIcon: ComponentType<{ className?: string }>;
  emptyMessage: string;
  emptyDetails?: TableEmptyDetails;
  currentRowId?: string;
}) {
  "use no memo";

  const selection = table
    .getFlatHeaders()
    .find((header) => header.column.id === "select");
  const selectable = !!selection;
  return (
    <div className={tableLayoutClasses(layout.breakpoint).compact}>
      <Table
        className="table-fixed"
        aria-label={pluralize(resourceName)}
        data-layout="compact"
      >
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {selection && (
              <TableHead scope="col" className="w-9 px-2">
                {flexRender(
                  selection.column.columnDef.header,
                  selection.getContext(),
                )}
              </TableHead>
            )}
            {[layout.primary, layout.secondary].map(({ id, label }, index) => {
              const column = table.getColumn(id);
              return (
                <TableHead
                  key={id}
                  scope="col"
                  aria-sort={column && columnAriaSort(column)}
                  className={cn(
                    "px-0",
                    index === 1 && (layout.secondary.widthClassName ?? "w-28"),
                  )}
                >
                  {column?.getCanSort() ? (
                    <ColumnSortButton column={column} className="px-1.5">
                      {label}
                    </ColumnSortButton>
                  ) : (
                    <span className="px-1.5">{label}</span>
                  )}
                </TableHead>
              );
            })}
            <TableHead scope="col" className="w-10 p-0">
              <span className="sr-only">Details</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length ? (
            rows.map((row) => (
              <CompactRow
                key={row.id}
                row={row}
                layout={layout}
                selectable={selectable}
                current={row.id === currentRowId}
              />
            ))
          ) : (
            <TableEmpty
              columns={selectable ? 4 : 3}
              message={emptyMessage}
              icon={emptyIcon}
              {...emptyDetails}
            />
          )}
        </TableBody>
      </Table>
    </div>
  );
}
