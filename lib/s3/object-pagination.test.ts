import { describe, expect, it } from "vitest";
import { nextObjectPageToken } from "./object-pagination";

describe("nextObjectPageToken", () => {
  const token = "opaque/+ ==";

  it("uses the supplied token unchanged when the listing is truncated", () => {
    expect(
      nextObjectPageToken(
        { isTruncated: true, nextContinuationToken: token },
        [],
      ),
    ).toBe(token);
  });

  it("does not navigate on a complete, missing, or repeated token", () => {
    expect(
      nextObjectPageToken(
        { isTruncated: false, nextContinuationToken: token },
        [],
      ),
    ).toBeUndefined();
    expect(
      nextObjectPageToken(
        { isTruncated: true, nextContinuationToken: null },
        [],
      ),
    ).toBeUndefined();
    expect(
      nextObjectPageToken({ isTruncated: true, nextContinuationToken: "" }, []),
    ).toBeUndefined();
    expect(
      nextObjectPageToken({ isTruncated: true, nextContinuationToken: token }, [
        token,
        "recent",
      ]),
    ).toBeUndefined();
  });
});
