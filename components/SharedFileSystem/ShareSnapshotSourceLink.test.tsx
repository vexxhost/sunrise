import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShareSnapshotSourceLink } from "./ShareSnapshotSourceLink";

describe("ShareSnapshotSourceLink", () => {
  it("uses the reported name without changing the source target", () => {
    const markup = renderToStaticMarkup(
      <ShareSnapshotSourceLink
        shareId="source-id"
        shareName="Application data"
      />,
    );
    expect(markup).toContain('href="/shared-file-systems/shares/source-id"');
    expect(markup).toContain(">Application data<");
  });

  it("falls back to the ID if no name is reported", () => {
    const markup = renderToStaticMarkup(
      <ShareSnapshotSourceLink shareId="source-id" />,
    );
    expect(markup).toContain(">source-id<");
    expect(markup).toContain('href="/shared-file-systems/shares/source-id"');
  });

  it("does not construct a link without a source ID", () => {
    const named = renderToStaticMarkup(
      <ShareSnapshotSourceLink shareName="Application data" />,
    );
    const absent = renderToStaticMarkup(<ShareSnapshotSourceLink />);
    expect(named).toContain(">Application data<");
    expect(absent).toContain("Not reported");
    expect(named).not.toContain("href=");
    expect(absent).not.toContain("href=");
  });
});
