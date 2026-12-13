import type { ColumnDef } from "@tanstack/react-table";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";

export const MAX_TABLE_FILTERS = 8;
export const MAX_TABLE_FILTER_VALUE_LENGTH = 256;
export const TABLE_FILTER_PARAM = "fieldFilter";

export const TABLE_FILTER_OPERATORS = {
  string: {
    equals: "Equals",
    notEquals: "Does not equal",
    contains: "Contains",
    notContains: "Does not contain",
  },
  number: {
    equals: "Equals",
    notEquals: "Does not equal",
    greaterThan: "Greater than",
    lessThan: "Less than",
    greaterThanOrEqual: "Greater than or equal",
    lessThanOrEqual: "Less than or equal",
  },
  boolean: { equals: "Is" },
  date: { equals: "On", before: "Before", after: "After" },
};

export type TableFilterType = keyof typeof TABLE_FILTER_OPERATORS;

export type TableFilterField = {
  id: string;
  label: string;
  type: TableFilterType;
};

export type TableFilter = {
  id: string;
  field: TableFilterField;
  operator: string;
  value: string;
};

export function tableFilterOptions(
  type: TableFilterType,
): Record<string, string> {
  return TABLE_FILTER_OPERATORS[type];
}

export function tableFilterFields<TData, TValue>(
  columns: ColumnDef<TData, TValue>[],
) {
  const fields: TableFilterField[] = [];
  for (const column of columns) {
    if ("columns" in column && column.columns?.length) {
      fields.push(...tableFilterFields(column.columns));
      continue;
    }
    const type = column.meta?.fieldType;
    const header =
      typeof column.header === "string" ? column.header : undefined;
    const key =
      "accessorKey" in column ? String(column.accessorKey) : undefined;
    const hasAccessor = key || ("accessorFn" in column && column.accessorFn);
    const id = column.id ?? key?.replaceAll(".", "_") ?? header;
    if (!type || !id || !hasAccessor) continue;
    const label =
      column.meta?.label ??
      header ??
      id
        .replace(/[_-]/g, " ")
        .replace(/\b\w/g, (letter) => letter.toUpperCase());
    fields.push({ id, label, type });
  }
  return fields;
}

function parseBoolean(value: unknown) {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase();
  if (["yes", "true", "1"].includes(word)) return true;
  if (["no", "false", "0"].includes(word)) return false;
}

function parseDate(value: string) {
  // OpenStack's timezone-less timestamps represent UTC.
  return Date.parse(
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)
      ? normalizeOpenStackTimestamp(value)
      : value,
  );
}

function parseNumber(value: unknown) {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !value.trim())
  ) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function createTableFilter(
  field: TableFilterField,
  operator: string,
  input: string,
): TableFilter | undefined {
  const value = input.trim();
  if (
    !Object.hasOwn(tableFilterOptions(field.type), operator) ||
    !value ||
    value.length > MAX_TABLE_FILTER_VALUE_LENGTH
  )
    return;
  if (field.type === "number" && parseNumber(value) === undefined) return;
  if (field.type === "boolean" && !/^(?:yes|no)$/i.test(value)) return;
  if (field.type === "date" && !Number.isFinite(parseDate(value))) return;
  return {
    id: JSON.stringify([field.id, operator, value]),
    field,
    operator,
    value,
  };
}

export function readTableFilters(
  values: string[],
  fields: readonly TableFilterField[],
) {
  const filters = new Map<string, TableFilter>();
  for (const value of values.slice(0, MAX_TABLE_FILTERS)) {
    if (value.length > 2048) continue;
    try {
      const parts: unknown = JSON.parse(value);
      if (
        !Array.isArray(parts) ||
        parts.length !== 3 ||
        !parts.every((part) => typeof part === "string")
      )
        continue;
      const [id, operator, input] = parts as [string, string, string];
      const field = fields.find((candidate) => candidate.id === id);
      const filter = field && createTableFilter(field, operator, input);
      if (filter) filters.set(filter.id, filter);
    } catch {
      // Ignore malformed URL entries without losing the rest of the view.
    }
  }
  return Array.from(filters.values());
}

export function writeTableFilters(
  search: URLSearchParams,
  filters: readonly TableFilter[],
) {
  search.delete(TABLE_FILTER_PARAM);
  for (const filter of filters) search.append(TABLE_FILTER_PARAM, filter.id);
}

export function tableFilterSuggestions(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) =>
    (typeof item === "string" && item.trim()) || typeof item === "number"
      ? [String(item)]
      : [],
  );
}

export function matchesTableFilter(
  raw: unknown,
  { field, operator, value }: TableFilter,
) {
  if (field.type === "boolean") {
    return parseBoolean(raw) === (value.toLowerCase() === "yes");
  }
  if (field.type === "date" || field.type === "number") {
    const number = field.type === "number";
    const left = number
      ? parseNumber(raw)
      : typeof raw === "string"
        ? parseDate(raw)
        : undefined;
    const right = number ? parseNumber(value) : parseDate(value);
    if (
      left === undefined ||
      right === undefined ||
      !Number.isFinite(left) ||
      !Number.isFinite(right)
    )
      return false;
    switch (operator) {
      case "equals":
        return number
          ? left === right
          : Math.floor(left / 86_400_000) === Math.floor(right / 86_400_000);
      case "notEquals":
        return left !== right;
      case "greaterThan":
      case "after":
        return left > right;
      case "lessThan":
      case "before":
        return left < right;
      case "greaterThanOrEqual":
        return left >= right;
      case "lessThanOrEqual":
        return left <= right;
      default:
        return false;
    }
  }
  const candidates = tableFilterSuggestions(raw);
  const search = value.toLowerCase();
  switch (operator) {
    case "equals":
      return candidates.some((candidate) => candidate.toLowerCase() === search);
    case "notEquals":
      return !candidates.some(
        (candidate) => candidate.toLowerCase() === search,
      );
    case "contains":
      return candidates.some((candidate) =>
        candidate.toLowerCase().includes(search),
      );
    case "notContains":
      return !candidates.some((candidate) =>
        candidate.toLowerCase().includes(search),
      );
    default:
      return false;
  }
}
