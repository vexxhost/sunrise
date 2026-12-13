import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShareStatusBadge } from "./ShareStatusBadge";

describe("ShareStatusBadge", () => {
  it("announces progress only when the view is following a transition", () => {
    const active = renderToStaticMarkup(
      <ShareStatusBadge status="creating" inProgress />,
    );
    const recycled = renderToStaticMarkup(
      <ShareStatusBadge status="creating" />,
    );
    expect(active).toContain('aria-label="Creating; operation in progress"');
    expect(recycled).toContain(">Creating<");
    expect(recycled).not.toContain('role="status"');
  });

  it("distinguishes a Manila error without showing an in-progress indicator", () => {
    const markup = renderToStaticMarkup(
      <ShareStatusBadge status="error_deferred_deleting" />,
    );
    expect(markup).toContain("Error Deferred Deleting");
    expect(markup).toContain("bg-destructive");
    expect(markup).not.toContain('role="status"');
  });
});
