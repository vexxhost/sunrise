import { describe, expect, it } from "vitest";
import { summarizeS3Inventory } from "@/lib/s3/inventory-summary";

describe("S3 inventory summary", () => {
  it("counts successful empty and populated inventories", () => {
    expect(
      summarizeS3Inventory({ ok: true, buckets: [] }, "buckets"),
    ).toEqual({ count: 0, listing: "Allowed" });
    expect(
      summarizeS3Inventory({ ok: true, roles: ["RoleOne"] }, "roles"),
    ).toEqual({ count: 1, listing: "Allowed" });
  });

  it("does not turn denied or unavailable inventories into zero", () => {
    expect(
      summarizeS3Inventory({ ok: true, accessDenied: true, buckets: [] }, "buckets"),
    ).toEqual({ count: null, listing: "Denied" });
    expect(summarizeS3Inventory({ ok: false }, "roles")).toEqual({
      count: null,
      listing: "Unavailable",
    });
  });
});
