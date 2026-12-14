import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OctaviaPoolRedirectPolicy } from "@/types/openstack";
import { PoolRedirectsTable } from "./PoolRedirectsTable";

const policy: OctaviaPoolRedirectPolicy = {
  id: "first-policy",
  name: "First redirect",
  position: 1,
  listener_id: "listener",
  redirect_pool_id: "pool",
  admin_state_up: false,
  provisioning_status: "ACTIVE",
  listener: { id: "listener", name: "Frontend" },
};

function render(policies: OctaviaPoolRedirectPolicy[]) {
  return renderToStaticMarkup(
    <PoolRedirectsTable loadBalancerId="lb" policies={policies} />,
  );
}

describe("Octavia pool redirects table", () => {
  it("orders policies by position within the listener and preserves exact policy links", () => {
    const later = {
      ...policy,
      id: "second-policy",
      name: "Second redirect",
      position: 2,
    };
    const markup = render([later, policy]);
    expect(
      markup.indexOf('aria-label="Details for First redirect"'),
    ).toBeLessThan(markup.indexOf('aria-label="Details for Second redirect"'));
    expect(markup).toContain(
      "/networking/load-balancers/lb/listeners/listener#l7-policy-first-policy",
    );
    expect(markup).toContain(
      "/networking/load-balancers/lb/listeners/listener#l7-policies",
    );
  });

  it("shows an unverified listener ID as text without offering a link", () => {
    const markup = render([
      { ...policy, listener_id: "unknown-listener", listener: null },
    ]);
    expect(markup).toContain("unknown-listener");
    expect(markup).not.toContain("/listeners/");
  });

  it("shows an empty state without table headers when there are no redirects", () => {
    const markup = render([]);
    expect(markup).toContain("No L7 policies target this pool.");
    expect(markup).not.toContain("<table");
  });
});
