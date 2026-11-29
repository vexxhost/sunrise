import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  octaviaTagDraft,
  octaviaTagsFromDrafts,
  OctaviaTagList,
  OctaviaTagsEditor,
} from "@/components/LoadBalancer/OctaviaTags";
import { validateOctaviaTags } from "@/lib/openstack/octavia-tags";

describe("OctaviaTagList", () => {
  it("renders exact tag values without hiding ambiguous whitespace", () => {
    const markup = renderToStaticMarkup(
      <OctaviaTagList tags={["env:test", " leading space"]} />,
    );

    expect(markup).toContain("env:test");
    expect(markup).toContain("&quot; leading space&quot;");
    expect(markup).toContain(
      'href="/networking/load-balancers?tag=+leading+space"',
    );
    expect(markup).toContain(
      'aria-label="Show load balancers tagged env:test"',
    );
  });

  it("treats URL characters and line breaks in tags as literal values", () => {
    const tag = " env:&tag=other#label+\\\r\n";
    const markup = renderToStaticMarkup(<OctaviaTagList tags={[tag]} />);
    const href = markup.match(/href="([^"]+)"/)?.[1];
    expect(href).toBeDefined();
    const url = new URL(href!, "https://sunrise.example");
    expect([...url.searchParams]).toEqual([["tag", tag]]);
    expect(url.hash).toBe("");
  });

  it("keeps legacy tags that cannot round-trip visible without links", () => {
    const markup = renderToStaticMarkup(
      <OctaviaTagList tags={["a,b", "\ud800"]} />,
    );
    expect(markup).not.toContain("<a ");
    expect(markup).toContain("a,b");
    expect(markup).toContain("\\ud800");
  });

  it("keeps tags visible but unlinked when the collection cannot filter", () => {
    const markup = renderToStaticMarkup(
      <OctaviaTagList filteringUnavailable tags={["env:test"]} />,
    );
    expect(markup).not.toContain("<a ");
    expect(markup).toContain("Load balancer tag filtering is unavailable.");
    expect(markup).toContain("env:test");
  });

  it("limits inline table tags while the detail view shows all links", () => {
    const tags = ["env:test", "team:cloud", "owner:ops", "app:web"];
    const table = renderToStaticMarkup(<OctaviaTagList compact tags={tags} />);
    const details = renderToStaticMarkup(<OctaviaTagList tags={tags} />);
    expect(table).toContain('aria-label="Show 2 more tags"');
    expect(table).not.toContain("owner%3Aops");
    expect(table.match(/href=/g)).toHaveLength(2);
    expect(details.match(/href=/g)).toHaveLength(4);
    expect(details).toContain("owner%3Aops");
  });

  it("renders an explicit empty state", () => {
    expect(renderToStaticMarkup(<OctaviaTagList tags={[]} />)).toContain(
      "None",
    );
  });

  it("distinguishes omitted tags from an empty set", () => {
    expect(renderToStaticMarkup(<OctaviaTagList />)).toContain("Unavailable");
  });
});

describe("OctaviaTagsEditor", () => {
  it("renders a multiline draft without putting carriage returns in the field", () => {
    const draft = octaviaTagDraft("first\r\nsecond\nliteral\\r\rend");
    const markup = renderToStaticMarkup(
      <OctaviaTagsEditor idPrefix="tag" onChange={() => {}} tags={[draft]} />,
    );

    expect(markup).toContain("<textarea");
    expect(markup).toContain(
      ">first\\r\nsecond\nliteral\\\\r\\rend</textarea>",
    );
  });

  it("preserves line endings and backslashes after editing a stored tag", () => {
    const original = "\nfirst\r\nsecond\nliteral\\r\rend ";
    const draft = octaviaTagDraft(original);
    expect(octaviaTagsFromDrafts([draft])).toEqual([original]);

    expect(
      octaviaTagsFromDrafts([
        { ...draft, text: draft.text.replace("second", "changed") },
        octaviaTagDraft(),
        octaviaTagDraft("\n"),
      ]),
    ).toEqual(["\nfirst\r\nchanged\nliteral\\r\rend ", "\n"]);
  });

  it("validates decoded length without truncating escape sequences", () => {
    const atLimit = "\\".repeat(58) + "\r\n";
    const tooLong = atLimit + "x";

    expect(
      validateOctaviaTags(octaviaTagsFromDrafts([octaviaTagDraft(atLimit)])),
    ).toEqual({ ok: true, tags: [atLimit] });
    const tags = octaviaTagsFromDrafts([octaviaTagDraft(tooLong)]);
    expect(tags).toEqual([tooLong]);
    expect(validateOctaviaTags(tags)).toMatchObject({ ok: false });
  });
});
