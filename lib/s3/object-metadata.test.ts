import { describe, expect, it } from "vitest";
import { objectMetadataFailure } from "./object-metadata";

describe("objectMetadataFailure", () => {
  it.each([
    [{ $metadata: { httpStatusCode: 403 } }, "denied"],
    [{ name: "NotFound", $metadata: { httpStatusCode: 403 } }, "denied"],
    [{ Code: "AccessDenied" }, "denied"],
    [{ $metadata: { httpStatusCode: 404 } }, "missing"],
    [{ name: "NoSuchKey" }, "missing"],
    [{ name: "NotFound", $metadata: { httpStatusCode: 500 } }, "unavailable"],
    [new TypeError("Failed to fetch"), "unavailable"],
  ] as const)("classifies %o as %s", (error, status) => {
    expect(objectMetadataFailure(error)).toBe(status);
  });
});
