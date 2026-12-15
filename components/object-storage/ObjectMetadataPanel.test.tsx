import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { objectMetadata } from "@/lib/s3/object-metadata";
import { ObjectMetadataPanel } from "./ObjectMetadataPanel";

describe("ObjectMetadataPanel", () => {
  it.each([
    ["denied", "Object metadata access denied"],
    ["unavailable", "Object metadata unavailable"],
  ] as const)("keeps %s reads retryable", (status, title) => {
    const markup = renderToStaticMarkup(
      <ObjectMetadataPanel
        result={{ status }}
        refreshing={false}
        onRefresh={() => {}}
      />,
    );
    expect(markup).toContain(title);
    expect(markup).toContain("Retry metadata");
    expect(markup).not.toContain("Content-Type");
  });

  it("shows a read-only refresh on successful metadata", () => {
    const data = objectMetadata("bucket", "object", {
      $metadata: {},
      ContentLength: 0,
      ContentType: "text/plain",
    });
    const markup = renderToStaticMarkup(
      <ObjectMetadataPanel
        result={{ status: "ready", data }}
        refreshing={false}
        onRefresh={() => {}}
      />,
    );
    expect(markup).toContain("text/plain");
    expect(markup).toContain("Refresh metadata");
  });
});
