import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HealthMonitorTable } from "./HealthMonitorTable";
import type { OctaviaHealthMonitor, OctaviaPool } from "@/types/openstack";

const pool: OctaviaPool = {
  id: "pool",
  name: "Backend",
  project_id: "project",
  provisioning_status: "ACTIVE",
  operating_status: "ONLINE",
  admin_state_up: true,
  protocol: "HTTP",
  lb_algorithm: "ROUND_ROBIN",
  healthmonitor_id: "monitor",
};
const monitor: OctaviaHealthMonitor = {
  id: "monitor",
  name: "Readiness check",
  project_id: "project",
  provisioning_status: "ACTIVE",
  operating_status: "ONLINE",
  admin_state_up: true,
  type: "HTTP",
  delay: 5,
  timeout: 3,
  max_retries: 2,
  max_retries_down: 4,
  http_method: "HEAD",
  url_path: "/ready",
  http_version: 1.1,
  domain_name: "backend.example.test",
  expected_codes: "200-204",
  pools: [{ id: pool.id }],
};

function renderMonitors(
  pools = [pool],
  monitors = [monitor],
  supportsChanges = true,
) {
  return renderToStaticMarkup(
    <HealthMonitorTable
      loadBalancerId="lb"
      pools={pools}
      monitors={monitors}
      busy={false}
      supportsChanges={supportsChanges}
      onAction={vi.fn()}
    />,
  );
}

describe("Octavia health monitor table", () => {
  it("shows endpoint checks and only allows deletion of a failed monitor", () => {
    const markup = renderMonitors(
      [pool],
      [{ ...monitor, provisioning_status: "ERROR" }],
    );
    expect(markup).toContain("HEAD /ready HTTP/1.1");
    expect(markup).toContain("backend.example.test");
    expect(markup).toContain("200-204");
    expect(markup).toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Edit health monitor Readiness check"/,
    );
    expect(markup).not.toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Delete health monitor Readiness check"/,
    );
    expect(markup).toContain(
      'aria-label="Delete health monitor Readiness check"',
    );
  });

  it("offers creation only when a pool does not already reference a monitor", () => {
    const missing = renderMonitors([pool], []);
    expect(missing).toContain("Unavailable");
    expect(missing).not.toContain("Add health monitor to");
    const unconfigured = renderMonitors(
      [{ ...pool, healthmonitor_id: null }],
      [],
    );
    expect(unconfigured).toContain("Not configured");
    expect(unconfigured).toContain(
      'aria-label="Add health monitor to Backend"',
    );
  });

  it("keeps the pool link and hides mutation controls when read-only", () => {
    const markup = renderMonitors([pool], [monitor], false);
    expect(markup).toContain("/networking/load-balancers/lb/pools/pool");
    expect(markup).not.toContain("Edit health monitor");
    expect(markup).not.toContain("Delete health monitor");
  });
});
