import { describe, expect, it } from "vitest";
import { clampDataTablePageIndex } from "./data-table-pagination";

describe("client table page clamping", () => {
  it("moves to the last available page when filtering removes the current page", () => {
    expect(clampDataTablePageIndex(1, 1)).toBe(0);
    expect(clampDataTablePageIndex(2, 2)).toBe(1);
  });

  it("keeps valid pages, including when a filter reset already moved to page one", () => {
    expect(clampDataTablePageIndex(1, 3)).toBe(1);
    expect(clampDataTablePageIndex(0, 3)).toBe(0);
  });

  it("uses page one for an empty result set", () => {
    expect(clampDataTablePageIndex(2, 0)).toBe(0);
    expect(clampDataTablePageIndex(0, 0)).toBe(0);
  });
});
