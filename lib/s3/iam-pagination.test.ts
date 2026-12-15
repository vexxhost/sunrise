import { describe, expect, it } from "vitest";
import {
  iamListPageCursor,
  IncompleteIamListError,
} from "@/lib/s3/iam-pagination";

describe("IAM detail pagination", () => {
  it("accepts RGW's legacy unpaginated response and an explicit last page", () => {
    expect(iamListPageCursor({ allowUnpaginated: true })({})).toBeUndefined();
    const advance = iamListPageCursor();
    expect(advance({ IsTruncated: true, Marker: "next+page=" })).toBe(
      "next+page=",
    );
    expect(advance({ IsTruncated: false })).toBeUndefined();
  });

  it.each([
    { IsTruncated: true },
    { IsTruncated: true, Marker: "  " },
    { IsTruncated: false, Marker: "unexpected" },
    { Marker: "unexpected" },
  ])("rejects inconsistent pagination: %j", (page) => {
      expect(() => iamListPageCursor()(page)).toThrow(IncompleteIamListError);
  });

  it("rejects an unmarked last page after pagination has started", () => {
    const advance = iamListPageCursor({ allowUnpaginated: true });
    advance({ IsTruncated: true, Marker: "next" });
    expect(() => advance({})).toThrow(IncompleteIamListError);
  });

  it("rejects a cycle even when the repeated marker is not the previous one", () => {
    const advance = iamListPageCursor();
    advance({ IsTruncated: true, Marker: "a" });
    advance({ IsTruncated: true, Marker: "b" });
    expect(() => advance({ IsTruncated: true, Marker: "a" })).toThrow(
      IncompleteIamListError,
    );
  });

  it("bounds an endless stream of distinct markers without discarding a complete twentieth page", () => {
    const advance = iamListPageCursor();
    for (let page = 1; page < 20; page++) {
      expect(advance({ IsTruncated: true, Marker: String(page) })).toBe(
        String(page),
      );
    }
    expect(() => advance({ IsTruncated: true, Marker: "20" })).toThrow(
      IncompleteIamListError,
    );
    expect(advance({ IsTruncated: false })).toBeUndefined();
  });

  it("requires an explicit terminal page for a role inventory, even on page one", () => {
    expect(() => iamListPageCursor()({})).toThrow(IncompleteIamListError);
    expect(iamListPageCursor()({ IsTruncated: false })).toBeUndefined();
  });
});
