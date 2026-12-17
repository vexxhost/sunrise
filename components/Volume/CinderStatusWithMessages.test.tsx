import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CinderStatusWithMessages } from "./CinderStatusWithMessages";

const resourceId = "2de94315-4fb9-4c3b-ba79-a397035fe142";

describe("Cinder status message links", () => {
  it("keeps the original status and links to the exact resource filter", () => {
    const html = renderToStaticMarkup(
      <CinderStatusWithMessages resourceId={resourceId.toUpperCase()}>
        <span>Error</span>
      </CinderStatusWithMessages>,
    );
    expect(html).toContain("<span>Error</span>");
    expect(html).toContain(`href="/compute/volumes/messages?q=${resourceId}"`);
    expect(html).toContain(">View messages</a>");
  });

  it.each([undefined, "", "invalid-volume", `req-${resourceId}`])(
    "does not link a missing or invalid resource ID (%j)",
    (id) => {
      expect(
        renderToStaticMarkup(
          <CinderStatusWithMessages resourceId={id}>
            <span>Error</span>
          </CinderStatusWithMessages>,
        ),
      ).toBe("<span>Error</span>");
    },
  );
});
