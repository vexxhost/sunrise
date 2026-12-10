import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("./request-server", () => ({ openstackRequest: request }));
vi.mock("./capabilities-server", () => ({
  NEUTRON_QOS_BANDWIDTH_DIRECTION_EXTENSION: "qos-bw-limit-direction",
  NEUTRON_QOS_MINIMUM_BANDWIDTH_INGRESS_EXTENSION: "qos-bw-minimum-ingress",
  NEUTRON_QOS_RULE_TYPE_DETAILS_EXTENSION: "qos-rule-type-details",
}));

import type { OpenStackServiceCapabilities } from "./capabilities";
import { discoverQosRuleOptions } from "./neutron-qos-rule-capabilities";
import { OpenStackRequestError } from "./request";

const capabilities = {
  discoveryStatus: "available",
  serviceType: "network",
  message: "",
  extensions: ["qos", "qos-bw-limit-direction", "qos-rule-type-details"],
} satisfies OpenStackServiceCapabilities;
const catalog = { rule_types: [{ type: "bandwidth_limit" }, { type: "dscp_marking" }, { type: "packet_rate_limit" }] };
const minimumCatalog = { rule_types: [{ type: "minimum_bandwidth" }, { type: "minimum_packet_rate" }] };
const range = (name: string, start: number, end: number) => ({
  parameter_name: name, parameter_type: "range", parameter_values: { start, end },
});
const choices = (name: string, values: (number | string)[]) => ({
  parameter_name: name, parameter_type: "choices", parameter_values: values,
});

describe("QoS rule capabilities", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("uses only the supported directions and ranges common to the reported drivers", async () => {
    request.mockResolvedValueOnce(catalog).mockResolvedValueOnce({
      rule_type: { drivers: [
        { supported_parameters: [range("max_kbps", 0, 100000), range("max_burst_kbps", 0, 5000), choices("direction", ["egress", "ingress"])] },
        { supported_parameters: [range("max_kbps", 10, 50000), choices("direction", ["egress"])] },
      ] },
    }).mockResolvedValueOnce({
      drivers: [
        { supported_parameters: [choices("dscp_mark", [0, 8, 46, 63])] },
        { supported_parameters: [choices("dscp_mark", [0, 46, 63])] },
      ],
    });
    await expect(discoverQosRuleOptions("RegionOne", capabilities)).resolves.toEqual([
      { type: "bandwidth_limit", directions: ["egress"], rate: { min: 10, max: 50000 }, sendDirection: true, burst: null },
      { type: "dscp_marking", marks: [0, 46] },
    ]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/v2.0/qos/rule-types", "/v2.0/qos/rule-types/bandwidth_limit", "/v2.0/qos/rule-types/dscp_marking",
    ]);
  });

  it("does not assume ingress or send direction without discovery", async () => {
    request.mockResolvedValueOnce(catalog);
    const options = await discoverQosRuleOptions("RegionOne", { ...capabilities, extensions: ["qos"] });
    expect(options[0]).toMatchObject({ type: "bandwidth_limit", directions: ["egress"], sendDirection: false });
    expect(request).toHaveBeenCalledOnce();
  });

  it("uses conservative defaults when only the type catalog is authorized", async () => {
    request.mockImplementation(async ({ path }: { path: string }) => {
      if (path === "/v2.0/qos/rule-types") return catalog;
      throw new OpenStackRequestError(403, "Restricted");
    });
    const options = await discoverQosRuleOptions("RegionOne", capabilities);
    expect(options[0]).toMatchObject({ type: "bandwidth_limit", directions: ["egress"], sendDirection: true });
    expect(options[1]).toMatchObject({ type: "dscp_marking", marks: expect.arrayContaining([0, 46]) });
  });

  it("does not offer rule types with no compatible values", async () => {
    request.mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce({
        drivers: [
          { supported_parameters: [range("max_kbps", 1, 20)] },
          { supported_parameters: [range("max_kbps", 30, 50)] },
        ],
      })
      .mockResolvedValueOnce({ drivers: [{ supported_parameters: [choices("dscp_mark", [63])] }] });
    await expect(discoverQosRuleOptions("RegionOne", capabilities)).resolves.toEqual([]);
  });

  it("intersects minimum-bandwidth directions and ranges, and only enables ingress with its own API extension", async () => {
    const drivers = { drivers: [
      { supported_parameters: [range("min_kbps", 0, 100000), choices("direction", ["ingress", "egress"])] },
      { supported_parameters: [range("min_kbps", 10, 50000), choices("direction", ["egress", "ingress"])] },
    ] };
    request.mockResolvedValueOnce(minimumCatalog).mockResolvedValueOnce(drivers);
    await expect(discoverQosRuleOptions("RegionOne", capabilities)).resolves.toEqual([
      { type: "minimum_bandwidth", directions: ["egress"], rate: { min: 10, max: 50000 } },
    ]);
    request.mockResolvedValueOnce(minimumCatalog).mockResolvedValueOnce(drivers);
    await expect(discoverQosRuleOptions("RegionOne", {
      ...capabilities, extensions: ["qos", "qos-rule-type-details", "qos-bw-minimum-ingress"],
    })).resolves.toEqual([
      { type: "minimum_bandwidth", directions: ["egress", "ingress"], rate: { min: 10, max: 50000 } },
    ]);
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/v2.0/qos/rule-types", "/v2.0/qos/rule-types/minimum_bandwidth",
      "/v2.0/qos/rule-types", "/v2.0/qos/rule-types/minimum_bandwidth",
    ]);
  });

  it("does not offer minimum-bandwidth writes without compatible driver parameters", async () => {
    request.mockResolvedValueOnce(minimumCatalog);
    await expect(discoverQosRuleOptions("RegionOne", { ...capabilities, extensions: ["qos"] })).resolves.toEqual([]);
    for (const result of [
      { drivers: [] },
      { drivers: [{ supported_parameters: [range("min_kbps", 0, 1000)] }] },
      { drivers: [{ supported_parameters: [range("min_kbps", 0, 1000), choices("direction", ["ingress"])] }] },
    ]) {
      request.mockResolvedValueOnce(minimumCatalog).mockResolvedValueOnce(result);
      await expect(discoverQosRuleOptions("RegionOne", capabilities)).resolves.toEqual([]);
    }
    request.mockResolvedValueOnce(minimumCatalog).mockRejectedValueOnce(new OpenStackRequestError(403, "Restricted"));
    await expect(discoverQosRuleOptions("RegionOne", capabilities)).resolves.toEqual([]);
  });
});
