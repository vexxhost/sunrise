import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ObjectBrowserTable } from "./ObjectBrowserTable";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";

const row: BrowserObjectRow = {
  kind: "object",
  name: "prior-page-object.txt",
  fullPath: "folder/prior-page-object.txt",
  size: 12,
  lastModified: null,
  storageClass: null,
  etag: null,
};

function renderPage(
  status: "loading" | "denied" | "unavailable" | "ready",
  rows: BrowserObjectRow[],
) {
  return renderToStaticMarkup(
    <ObjectBrowserTable
      mode="proxy"
      downloadScopeStamp="fixture-scope"
      bucket="fixture-bucket"
      rows={rows}
      refetch={() => {}}
      isRefetching={false}
      listingStatus={status}
      pages={{
        pageNumber: 2,
        continuationToken: "page-two",
        selectionScope: "fixture-scope",
        nextToken: () => "page-three",
        next: () => {},
        previous: () => {},
        reset: () => {},
      }}
      rowActions={[]}
      onRemove={() => {}}
      regionRef={null}
    />,
  );
}

describe("object browser page states", () => {
  it.each([
    ["loading", "Loading objects", "status"],
    ["denied", "Object listing denied", "status"],
    ["unavailable", "Object list unavailable", "alert"],
  ] as const)(
    "shows %s instead of stale rows or an empty result",
    (status, title, role) => {
      const markup = renderPage(status, [row]);
      expect(markup).toContain(title);
      expect(markup).toContain(`role="${role}"`);
      expect(markup).not.toContain(row.name);
      expect(markup).not.toContain("No objects found.");
      expect(markup).toContain('aria-label="Filter page"');
      expect(markup).toContain('aria-label="Previous object page"');
      expect(
        markup.match(/<button[^>]*aria-label="Next object page"[^>]*>/)?.[0],
      ).toMatch(/\s(?:disabled=""|aria-disabled="true")/);
      expect(markup).toContain("Refresh");
    },
  );

  it("uses the empty message only for a successfully loaded empty page", () => {
    expect(renderPage("ready", [])).toContain("No objects found.");
  });

  it("uses a native scoped download link for the exact object key", () => {
    const fullPath = "/folder//caf\u00e9 #%.png";
    const markup = renderPage("ready", [{ ...row, fullPath }]);
    expect(markup).toContain(
      'href="/object-storage/buckets/fixture-bucket/download?key=%2Ffolder%2F%2Fcaf%C3%A9+%23%25.png&amp;scope=fixture-scope"',
    );
    expect(markup).toContain('aria-label="Download"');
  });
});
