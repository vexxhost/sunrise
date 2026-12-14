import { describe, expect, it } from "vitest";

import {
  formatIpCount,
  ipCapacity,
  ipUsagePercentage,
  parseIpAvailabilityJson,
  parseNetworkIpAvailability,
} from "@/lib/openstack/neutron-ip-availability";

function payload() {
  return {
    network_ip_availability: {
      network_id: "network-a",
      network_name: "private",
      project_id: "project-a",
      total_ips: 253,
      used_ips: 4,
      subnet_ip_availability: [
        {
          subnet_id: "subnet-a",
          subnet_name: "private-v4",
          ip_version: 4,
          cidr: "192.0.2.0/24",
          total_ips: 253,
          used_ips: 4,
        },
      ],
    },
  };
}

describe("Neutron network IP availability", () => {
  it("parses the base network and subnet counters", () => {
    expect(parseNetworkIpAvailability(payload(), "network-a")).toEqual({
      network_id: "network-a",
      network_name: "private",
      project_id: "project-a",
      tenant_id: undefined,
      total_ips: "253",
      used_ips: "4",
      ip_availability_details: undefined,
      subnet_ip_availability: [
        {
          subnet_id: "subnet-a",
          subnet_name: "private-v4",
          ip_version: 4,
          cidr: "192.0.2.0/24",
          total_ips: "253",
          used_ips: "4",
          ip_availability_details: undefined,
        },
      ],
    });
  });

  it("prefers detailed allocation-pool counters when available", () => {
    const response = payload();
    const details = {
      total_ips_in_subnet: 254,
      total_ips_in_allocation_pool: 240,
      used_ips_in_subnet: 7,
      used_ips_in_allocation_pool: 3,
    };
    const detailedResponse = {
      network_ip_availability: {
        ...response.network_ip_availability,
        ip_availability_details: details,
        subnet_ip_availability:
          response.network_ip_availability.subnet_ip_availability.map(
            (subnet) => ({ ...subnet, ip_availability_details: details }),
          ),
      },
    };

    const availability = parseNetworkIpAvailability(
      detailedResponse,
      "network-a",
    );
    expect(ipCapacity(availability)).toEqual({
      available: BigInt(237),
      total: BigInt(240),
      used: BigInt(3),
      usageExceedsCapacity: false,
    });
    expect(ipCapacity(availability.subnet_ip_availability[0])).toEqual({
      available: BigInt(237),
      total: BigInt(240),
      used: BigInt(3),
      usageExceedsCapacity: false,
    });
  });

  it("does not report negative capacity for legacy out-of-pool allocations", () => {
    expect(ipCapacity({ total_ips: "2", used_ips: "3" })).toEqual({
      available: BigInt(0),
      total: BigInt(2),
      used: BigInt(3),
      usageExceedsCapacity: true,
    });
    expect(
      ipUsagePercentage(ipCapacity({ total_ips: "2", used_ips: "3" })),
    ).toBe(100);
  });

  it("keeps adjacent IPv6-sized counts distinct from wire JSON through display", () => {
    const raw = `{
      "network_ip_availability": {
        "network_id": "network-a",
        "network_name": "IPv6 pool",
        "total_ips": 340282366920938463463374607431768211456,
        "used_ips": 340282366920938463463374607431768211455,
        "subnet_ip_availability": []
      }
    }`;
    const availability = parseNetworkIpAvailability(
      parseIpAvailabilityJson(raw),
      "network-a",
    );
    expect(availability.total_ips).toBe(
      "340282366920938463463374607431768211456",
    );
    expect(availability.used_ips).toBe(
      "340282366920938463463374607431768211455",
    );
    const capacity = ipCapacity(availability);
    expect(formatIpCount(capacity.available)).toBe("1");
    expect(formatIpCount(capacity.used)).toBe(
      "340,282,366,920,938,463,463,374,607,431,768,211,455",
    );
    expect(() => JSON.stringify(availability)).not.toThrow();
  });

  it("computes ratios for large pools and distinguishes reported zero from out-of-pool use", () => {
    expect(
      ipUsagePercentage(
        ipCapacity({
          total_ips: "18446744073709551616",
          used_ips: "9223372036854775808",
        }),
      ),
    ).toBe(50);
    expect(
      ipUsagePercentage(ipCapacity({ total_ips: "0", used_ips: "0" })),
    ).toBe(0);
    expect(
      ipUsagePercentage(ipCapacity({ total_ips: "0", used_ips: "1" })),
    ).toBe(100);
    expect(
      ipCapacity({
        total_ips: "18446744073709551615",
        used_ips: "18446744073709551616",
      }).usageExceedsCapacity,
    ).toBe(true);
  });

  it("rejects fractional counters and numbers that were already rounded", () => {
    const rounded = payload();
    rounded.network_ip_availability.total_ips = Number("18446744073709551615");
    expect(() => parseNetworkIpAvailability(rounded, "network-a")).toThrow(
      "Invalid Neutron",
    );
    const fractional = JSON.stringify(payload()).replace(
      '"used_ips":4',
      '"used_ips":4.00000000000000001',
    );
    expect(() =>
      parseNetworkIpAvailability(
        parseIpAvailabilityJson(fractional),
        "network-a",
      ),
    ).toThrow("Invalid Neutron");
  });

  it("rejects malformed and mismatched responses", () => {
    expect(() => parseNetworkIpAvailability(payload(), "network-b")).toThrow(
      "another network",
    );
    const invalid = payload();
    invalid.network_ip_availability.subnet_ip_availability[0].used_ips = -1;
    expect(() => parseNetworkIpAvailability(invalid, "network-a")).toThrow(
      "Invalid Neutron subnet IP availability response",
    );
  });
});
