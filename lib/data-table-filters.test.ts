import type { ColumnDef } from "@tanstack/react-table";
import { describe, expect, it } from "vitest";
import {
  createTableFilter,
  matchesTableFilter,
  MAX_TABLE_FILTERS,
  MAX_TABLE_FILTER_VALUE_LENGTH,
  readTableFilters,
  tableFilterFields,
  tableFilterSuggestions,
  TABLE_FILTER_PARAM,
  writeTableFilters,
} from "./data-table-filters";

type Item = { name: string; settings: { active: boolean }; size: number };
const columns: ColumnDef<Item>[] = [
  { accessorKey: "name", header: "Name", meta: { fieldType: "string" } },
  {
    accessorKey: "settings.active",
    header: "Active",
    meta: { fieldType: "boolean" },
  },
  {
    id: "computed",
    accessorFn: (row) => row.size,
    header: "Size",
    meta: { fieldType: "number" },
  },
  { id: "actions", header: "Actions", meta: { fieldType: "string" } },
];
const fields = tableFilterFields(columns);

describe("loaded-row table filters", () => {
  it("uses addressable field IDs, including nested and computed accessors", () => {
    expect(fields.map(({ id }) => id)).toEqual([
      "name",
      "settings_active",
      "computed",
    ]);
  });

  it("round-trips an opaque value and preserves server tags and other parameters", () => {
    const params = new URLSearchParams("tag=env%3Aqa&tag=team&launch=snapshot");
    const filter = createTableFilter(fields[0], "equals", 'a & "b" / Rašė')!;
    writeTableFilters(params, [filter]);
    expect(
      readTableFilters(
        new URLSearchParams(params.toString()).getAll(TABLE_FILTER_PARAM),
        fields,
      ),
    ).toEqual([filter]);
    expect(params.getAll("tag")).toEqual(["env:qa", "team"]);
    expect(params.get("launch")).toBe("snapshot");
    writeTableFilters(params, []);
    expect(params.has(TABLE_FILTER_PARAM)).toBe(false);
    expect(params.getAll("tag")).toEqual(["env:qa", "team"]);
  });

  it("ignores malformed fields, operators and values, and bounds the URL input", () => {
    const valid = '["name","contains","node"]';
    expect(
      readTableFilters(
        [
          "not JSON",
          '["missing","equals","v"]',
          '["computed","contains","2"]',
          '["name","__proto__","v"]',
          '["computed","equals","Infinity"]',
          JSON.stringify([
            "name",
            "equals",
            "x".repeat(MAX_TABLE_FILTER_VALUE_LENGTH + 1),
          ]),
          valid,
          valid,
        ],
        fields,
      ).map(({ id }) => id),
    ).toEqual([valid]);
    expect(
      readTableFilters(
        Array.from({ length: 10 }, (_, index) =>
          JSON.stringify(["name", "equals", String(index)]),
        ),
        fields,
      ),
    ).toHaveLength(MAX_TABLE_FILTERS);
  });

  it("uses address candidates for equality and negative comparisons", () => {
    const addresses = ["10.13.55.194", "2001:DB8::9"];
    const filter = createTableFilter(fields[0], "equals", "2001:db8::9")!;
    expect(tableFilterSuggestions(addresses)).toEqual(addresses);
    expect(matchesTableFilter(addresses, filter)).toBe(true);
    expect(
      matchesTableFilter(addresses, { ...filter, operator: "notEquals" }),
    ).toBe(false);
    expect(tableFilterSuggestions({ addr: addresses[0] })).toEqual([]);
  });

  it("does not treat a string false, missing number or missing boolean as a positive match", () => {
    const yes = createTableFilter(fields[1], "equals", "Yes")!;
    const no = createTableFilter(fields[1], "equals", "No")!;
    expect(matchesTableFilter("false", yes)).toBe(false);
    expect(matchesTableFilter("false", no)).toBe(true);
    expect(matchesTableFilter(undefined, no)).toBe(false);
    expect(
      matchesTableFilter(null, createTableFilter(fields[2], "equals", "0")!),
    ).toBe(false);
  });

  it("compares On dates in UTC", () => {
    const filter = createTableFilter(
      { id: "created", label: "Created", type: "date" },
      "equals",
      "2026-12-13",
    )!;
    expect(matchesTableFilter("2026-12-13T23:59:59", filter)).toBe(true);
    expect(matchesTableFilter("2026-12-14T01:00:00+02:00", filter)).toBe(true);
    expect(matchesTableFilter("2026-12-13T23:00:00-03:00", filter)).toBe(false);
  });
});
