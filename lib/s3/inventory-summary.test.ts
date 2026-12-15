import { describe, expect, it } from "vitest";
import {
  s3InventoryStatus,
  summarizeS3Inventory,
} from "@/lib/s3/inventory-summary";

describe("S3 inventory summary", () => {
  it("counts successful empty and populated inventories", () => {
    expect(summarizeS3Inventory({ ok: true, buckets: [] }, "buckets")).toEqual({
      count: 0,
      listing: "Allowed",
    });
    expect(
      summarizeS3Inventory({ ok: true, roles: ["RoleOne"] }, "roles"),
    ).toEqual({ count: 1, listing: "Allowed" });
  });

  it("does not turn denied or unavailable inventories into zero", () => {
    expect(
      summarizeS3Inventory(
        { ok: true, accessDenied: true, buckets: [] },
        "buckets",
      ),
    ).toEqual({ count: null, listing: "Denied" });
    expect(summarizeS3Inventory({ ok: false }, "roles")).toEqual({
      count: null,
      listing: "Unavailable",
    });
  });
});

describe("S3 list visibility", () => {
  it.each([
    [undefined, null, "loading"],
    [undefined, "read failed", "unavailable"],
    [{ accessDenied: false }, null, "ready"],
    [{ accessDenied: false }, "refresh failed", "stale"],
    [{ accessDenied: true }, null, "denied"],
    [{ accessDenied: true }, "refresh failed", "unavailable"],
  ] as const)(
    "classifies snapshot %j with error %j as %s",
    (inventory, error, status) => {
      expect(s3InventoryStatus(inventory, error)).toBe(status);
    },
  );
});
