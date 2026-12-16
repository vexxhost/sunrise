import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ResourceStatusBadge } from "./ResourceStatusBadge";

describe("resource status badge", () => {
  it("keeps the settled badge tone and uses whole-word intrinsic sizing", () => {
    const markup = renderToStaticMarkup(
      <ResourceStatusBadge label="Available" variant="secondary" />,
    );
    expect(markup).toContain("bg-secondary");
    expect(markup).toContain("wrap-break-word");
    expect(markup).not.toContain("wrap-anywhere");
    expect(markup).toContain(">Available</span>");
    expect(markup).not.toContain('role="status"');
  });

  it("uses the same sizing and preserves accessible progress text", () => {
    const markup = renderToStaticMarkup(
      <ResourceStatusBadge label="Preparing Attachment" inProgress />,
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-label="Preparing Attachment; operation in progress"');
    expect(markup).toContain("wrap-break-word");
    expect(markup).not.toContain("whitespace-nowrap");
  });
});
