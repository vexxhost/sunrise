import { renderToStaticMarkup } from "react-dom/server";
import { MapPin } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { Selector } from "@/components/navigation/Selector";

describe("Selector", () => {
  it("exposes the active selection through an icon-only menu trigger", () => {
    const items = [
      { id: "region-one", name: "RegionOne" },
      { id: "region-two", name: "RegionTwo" },
    ];
    const html = renderToStaticMarkup(
      <Selector
        items={items}
        selectedItem={items[0]}
        label="Region"
        icon={MapPin}
        itemLabel={(item) => item.name}
        onSelect={vi.fn(async () => undefined)}
      />,
    );

    const trigger = html.match(
      /<button[^>]*aria-label="Region: RegionOne"[^>]*>(.*?)<\/button>/,
    );

    expect(trigger).not.toBeNull();
    expect(trigger?.[1]).not.toContain("RegionOne");
    expect(html).toContain('title="Region: RegionOne"');
    expect(html).toContain('aria-haspopup="menu"');
  });
});
