import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { buildCloudContextSnapshot } from "@/lib/cloud-context-snapshot";
import type { OperatorAdvisoryGroup } from "@/lib/operator-advisory-policy";
import { CloudContextProvider } from "./CloudContext";
import { OperatorAdvisory } from "./OperatorAdvisory";

function render(
  groups?: readonly OperatorAdvisoryGroup[],
  regionId = "RegionOne",
) {
  const snapshot = buildCloudContextSnapshot({
    session: { regionId },
    prefs: {},
    projects: [],
    regions: [],
    catalog: null,
    operatorAdvisoryGroups: groups,
  });
  return renderToStaticMarkup(
    <CloudContextProvider value={snapshot}>
      <OperatorAdvisory
        id="object-storage.direct-browser-cors"
        regionId="RegionOne"
      >
        RGW needs CORS
      </OperatorAdvisory>
      <OperatorAdvisory
        id="networking.port-forwarding-unsupported"
        regionId="RegionOne"
      >
        Port forwarding unavailable
      </OperatorAdvisory>
      <MutationAlert title="Direct browser unavailable">
        <button type="button">Retry</button>
      </MutationAlert>
    </CloudContextProvider>,
  );
}

describe("OperatorAdvisory", () => {
  it("hides operator notices without removing an error or its recovery action", () => {
    const html = render();
    expect(html).not.toContain("data-operator-advisory");
    expect(html).not.toContain("RGW needs CORS");
    expect(html).not.toContain("Port forwarding unavailable");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Direct browser unavailable");
    expect(html).toContain('<button type="button">Retry</button>');
  });

  it("shows only the enabled group and exposes a stable notice ID", () => {
    const html = render(["object-storage"]);
    expect(html).toContain(
      'data-operator-advisory="object-storage.direct-browser-cors"',
    );
    expect(html).toContain('data-operator-advisory-group="object-storage"');
    expect(html).toContain("RGW needs CORS");
    expect(html).not.toContain("Port forwarding unavailable");
  });

  it("does not apply settings from a different region", () => {
    expect(render(["object-storage"], "RegionTwo")).not.toContain(
      "RGW needs CORS",
    );
  });
});
