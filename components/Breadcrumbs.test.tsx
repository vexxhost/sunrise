import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Breadcrumbs } from "./Breadcrumbs";

vi.mock("next/navigation", () => ({
  usePathname: () => "/compute/volumes/messages",
}));

it("labels the Block Storage Messages breadcrumb without changing its parent URL", () => {
  const html = renderToStaticMarkup(<Breadcrumbs singleLine />);
  expect(html).toContain('title="Messages">Messages</span>');
  expect(html).toContain('href="/compute/volumes"');
  expect(html).not.toContain('title="messages"');
});
