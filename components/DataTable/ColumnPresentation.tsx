import { flexRender, type Cell, type Column } from "@tanstack/react-table";
import { formatDistanceToNow } from "date-fns";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatAge } from "@/lib/openstack/time";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { cn } from "@/lib/utils";
import { IDCell } from "./IDCell";
import type { ReactNode } from "react";

export function isIdColumn<TData, TValue>(column: Column<TData, TValue>) {
  return (
    column.columnDef.header === "ID" || !!column.columnDef.meta?.idResourceKind
  );
}

export function columnAriaSort<TData, TValue>(column: Column<TData, TValue>) {
  const sort = column.getIsSorted();
  return sort === "asc"
    ? "ascending"
    : sort === "desc"
      ? "descending"
      : undefined;
}

export function ColumnSortButton<TData, TValue>({
  column,
  children,
  className,
}: {
  column: Column<TData, TValue>;
  children: ReactNode;
  className?: string;
}) {
  "use no memo";

  const sorted = column.getIsSorted();
  const Icon =
    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <Button
      variant="ghost"
      onClick={() => column.toggleSorting(sorted === "asc")}
      className={cn(
        "h-full min-h-10 w-full justify-between rounded-none px-3 py-2 text-sm font-semibold hover:bg-transparent",
        className,
      )}
    >
      <span>{children}</span>
      <Icon className={cn("size-3 shrink-0", !sorted && "opacity-50")} />
    </Button>
  );
}

export function DataTableCellValue<TData, TValue>({
  cell,
  wrapId,
}: {
  cell: Cell<TData, TValue>;
  wrapId?: boolean;
}) {
  "use no memo";

  const { columnDef } = cell.column;
  const value = cell.getValue();
  const meta = columnDef.meta;
  if (isIdColumn(cell.column) && typeof value === "string" && value.length) {
    return (
      <IDCell
        value={value}
        wrap={wrapId}
        href={
          meta?.idResourceKind
            ? resourceDetailHref(meta.idResourceKind, value)
            : undefined
        }
      />
    );
  }
  if (meta?.fieldType === "date" && meta.dateDisplay !== "custom") {
    if (meta.dateDisplay === "age") return formatAge(value);
    if (typeof value === "string") {
      try {
        return formatDistanceToNow(new Date(value), { addSuffix: true });
      } catch {
        // Fall back to the column's renderer for malformed dates.
      }
    }
  }
  return flexRender(columnDef.cell, cell.getContext());
}
