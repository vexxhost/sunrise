import { describe, expect, it } from "vitest";
import { subnetPoolMatchesNetwork } from "./neutron-subnet-pool-allocation";

const pool = { id: "pool1", name: "Test pool", ip_version: 4 as const, min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28, address_scope_id: "scope1" };
const network = { ipv4_address_scope: null, ipv6_address_scope: null };

describe("subnet pool network compatibility", () => {
  it("selects only the requested IP family, independently of other-family subnets", () => {
    const otherFamily = [{ ip_version: 6 as const, subnetpool_id: "pool2" }];
    expect(subnetPoolMatchesNetwork(pool, network, otherFamily, 4)).toBe(true);
    expect(subnetPoolMatchesNetwork(pool, network, otherFamily, 6)).toBe(false);
  });

  it("matches the existing same-family pool when the network has no scope", () => {
    expect(subnetPoolMatchesNetwork(pool, network, [{ ip_version: 4, subnetpool_id: pool.id }], 4)).toBe(true);
    expect(subnetPoolMatchesNetwork(pool, network, [{ ip_version: 4, subnetpool_id: "pool2" }], 4)).toBe(false);
    expect(subnetPoolMatchesNetwork(pool, network, [{ ip_version: 4, subnetpool_id: null }], 4)).toBe(false);
  });

  it("allows different pools in the network's address scope, not pools in another scope", () => {
    const current = [{ ip_version: 4 as const, subnetpool_id: "pool2" }];
    expect(subnetPoolMatchesNetwork(pool, { ...network, ipv4_address_scope: "scope1" }, current, 4)).toBe(true);
    expect(subnetPoolMatchesNetwork(pool, { ...network, ipv4_address_scope: "scope2" }, current, 4)).toBe(false);
  });
});
