"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import type { ColumnDef } from "@tanstack/react-table";
import {
  readTableFilters,
  tableFilterFields,
  TABLE_FILTER_PARAM,
  writeTableFilters,
  type TableFilter,
} from "@/lib/data-table-filters";

export function useTableUrlFilters<TData, TValue>(
  columns: ColumnDef<TData, TValue>[],
) {
  // Keep the table's filter array stable across history restores and unrelated query changes.
  const search = JSON.stringify(useSearchParams().getAll(TABLE_FILTER_PARAM));
  const filters = useMemo(
    () =>
      readTableFilters(
        JSON.parse(search) as string[],
        tableFilterFields(columns),
      ),
    [search, columns],
  );

  function onChange(next: TableFilter[]) {
    const url = new URL(window.location.href);
    writeTableFilters(url.searchParams, next);
    if (url.href !== window.location.href)
      window.history.pushState(null, "", url);
  }

  return { filters, onChange };
}
