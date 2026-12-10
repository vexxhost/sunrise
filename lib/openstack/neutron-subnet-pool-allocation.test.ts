import { describe, expect, it } from "vitest";
import { regionalDefaultSubnetPool, subnetPoolEmptyMessage, subnetPoolMatchesNetwork } from "./neutron-subnet-pool-allocation";

const pool = { id: "pool1", name: "Test pool", ip_version: 4 as const, min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28, address_scope_id: "scope1" };
const network = { ipv4_address_scope: null, ipv6_address_scope: null };

describe("regional default subnet pools", () => {
  const default4 = { ...pool, is_default: true };
  const default6 = { ...default4, id: "pool2", ip_version: 6 as const };

  it("only offers a confirmed default for the selected IP family", () => {
    expect(regionalDefaultSubnetPool([default4, default6], 4)).toBe(default4);
    expect(regionalDefaultSubnetPool([default4, default6], 6)).toBe(default6);
    expect(regionalDefaultSubnetPool([pool, default6], 4)).toBeUndefined();
  });

  it("does not choose between duplicate visible defaults", () => {
    expect(regionalDefaultSubnetPool([default4, { ...default4, id: "conflict" }], 4)).toBeUndefined();
  });
});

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

  it("explains why manual IPv4 subnets block pool selection without blocking the IPv6 family", () => {
    const subnets = [{ ip_version: 4 as const, subnetpool_id: null }];
    const ipv6Pool = { ...pool, ip_version: 6 as const, address_scope_id: null };
    expect(subnetPoolMatchesNetwork(pool, network, subnets, 4)).toBe(false);
    expect(subnetPoolMatchesNetwork(ipv6Pool, network, subnets, 6)).toBe(true);
    expect(subnetPoolEmptyMessage([pool, ipv6Pool], network, subnets, 4)).toContain("manually addressed IPv4 subnets");
    expect(subnetPoolEmptyMessage([], network, subnets, 6)).toBe("No IPv6 subnet pools are available to this project.");
  });

  it("distinguishes lack of access from scope and existing pool incompatibility", () => {
    expect(subnetPoolEmptyMessage([], network, [], 4)).toBe("No IPv4 subnet pools are available to this project.");
    expect(subnetPoolEmptyMessage([pool], { ...network, ipv4_address_scope: "scope2" }, [], 4)).toContain("address scope");
    expect(subnetPoolEmptyMessage([pool], network, [{ ip_version: 4, subnetpool_id: "pool2" }], 4)).toContain("pool already used");
  });
});
