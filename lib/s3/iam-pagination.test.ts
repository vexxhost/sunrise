import { describe, expect, it } from "vitest";
import {
  iamDetailPageCursor,
  IncompleteIamListError,
} from "@/lib/s3/iam-pagination";

describe("IAM detail pagination", () => {
  it("accepts RGW's legacy unpaginated response and an explicit last page", () => {
    expect(iamDetailPageCursor()({})).toBeUndefined();
    const advance = iamDetailPageCursor();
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
    expect(() => iamDetailPageCursor()(page)).toThrow(IncompleteIamListError);
  });

  it("rejects an unmarked last page after pagination has started", () => {
    const advance = iamDetailPageCursor();
    advance({ IsTruncated: true, Marker: "next" });
    expect(() => advance({})).toThrow(IncompleteIamListError);
  });

  it("rejects a cycle even when the repeated marker is not the previous one", () => {
    const advance = iamDetailPageCursor();
    advance({ IsTruncated: true, Marker: "a" });
    advance({ IsTruncated: true, Marker: "b" });
    expect(() => advance({ IsTruncated: true, Marker: "a" })).toThrow(
      IncompleteIamListError,
    );
  });

  it("bounds an endless stream of distinct markers without discarding a complete twentieth page", () => {
    const advance = iamDetailPageCursor();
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
});
