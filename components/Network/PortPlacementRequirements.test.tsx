import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { PortPlacementRequirements } from "./PortPlacementRequirements";

function render(
  port: { resource_request?: unknown },
  status: OpenStackFeatureSupport["status"] = "supported",
) {
  return renderToStaticMarkup(
    <PortPlacementRequirements port={port} support={{ status, message: "" }} />,
  );
}

describe("Port Placement requirements", () => {
  it("distinguishes unsupported, unreported, and explicitly empty requests", () => {
    expect(render({}, "unsupported")).toBe("");
    expect(render({})).toContain("Placement requirements were not returned.");
    expect(render({ resource_request: null })).toContain(
      "No Placement resources requested.",
    );
  });

  it("shows reported legacy requests even without extension discovery", () => {
    const markup = render(
      {
        resource_request: {
          resources: { NET_BW_IGR_KILOBIT_PER_SEC: 20_000 },
          required: ["CUSTOM_PHYSNET_ARCHIVE"],
        },
      },
      "unsupported",
    );

    expect(markup).toContain("Ungrouped request");
    expect(markup).not.toContain("<details");
    expect(markup).toContain("20,000");
    expect(markup).toContain('aria-label="Copy trait CUSTOM_PHYSNET_ARCHIVE"');
  });

  it("shows grouped facts and leaves unmatched subtree IDs visible", () => {
    const markup = render({
      resource_request: {
        request_groups: [
          { id: "bandwidth", resources: { NET_BW_EGR_KILOBIT_PER_SEC: 1_000 } },
          { id: "packet-rate", required: ["CUSTOM_VNIC_TYPE_NORMAL"] },
        ],
        same_subtree: ["bandwidth", "packet-rate", "unreported-member"],
      },
    });

    expect(markup.match(/<details[^>]*>/g)).toHaveLength(2);
    expect(markup).not.toContain('open=""');
    expect(markup).toContain("Same resource-provider subtree");
    expect(markup).toContain("unreported-member");
  });
});
