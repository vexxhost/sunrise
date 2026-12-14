"use client";

import { createContext, useContext, type ComponentType } from "react";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import pluralize from "pluralize";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  CompactTable,
  compactTableAnchor,
  tableLayoutClasses,
  type CompactTableLayout,
} from "./CompactTable";
import { DataTableCellValue } from "./ColumnPresentation";

const CompactPresentation = createContext(false);

export function RelatedResourceAnchor({
  id,
  ...props
}: React.ComponentProps<"div"> & { id: string }) {
  const compact = useContext(CompactPresentation);
  return <div id={compact ? compactTableAnchor(id) : id} {...props} />;
}

export function RelatedResourcesTable<T extends { id: string }>({
  columns,
  data,
  emptyIcon,
  emptyMessage,
  layout,
  resourceName,
}: {
  columns: ColumnDef<T>[];
  data: T[];
  emptyIcon: ComponentType<{ className?: string }>;
  emptyMessage: string;
  layout: CompactTableLayout<T>;
  resourceName: string;
}) {
  "use no memo";

  // Related collections keep the server order and have no list toolbar.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    columns,
    data,
    enableSorting: false,
    getCoreRowModel: getCoreRowModel(),
    getRowId: ({ id }) => id,
  });
  const rows = table.getRowModel().rows;
  if (!rows.length) {
    return (
      <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground">
        {emptyMessage}
      </p>
    );
  }
  return (
    <div className="@container/data-table rounded-md border">
      <CompactPresentation.Provider value>
        <CompactTable
          emptyIcon={emptyIcon}
          emptyMessage={emptyMessage}
          layout={layout}
          resourceName={resourceName}
          rows={rows}
          table={table}
        />
      </CompactPresentation.Provider>
      <Table
        aria-label={pluralize(resourceName)}
        className={tableLayoutClasses(layout.breakpoint).full}
      >
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} className="hover:bg-transparent">
              {group.headers.map((header) => (
                <TableHead
                  key={header.id}
                  scope="col"
                  className="px-2 whitespace-normal"
                >
                  {flexRender(
                    header.column.columnDef.header,
                    header.getContext(),
                  )}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.id}
              id={layout.getRowAnchor?.(row.original)}
              className={layout.getRowAnchor ? "scroll-mt-24" : undefined}
            >
              {row.getVisibleCells().map((cell) => (
                <TableCell
                  key={cell.id}
                  className="px-2 whitespace-normal wrap-anywhere"
                >
                  <DataTableCellValue cell={cell} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
