import { describe, expect, it } from "vitest";
import { routerSubnetInterfaces } from "./neutron-router-interfaces";

describe("router subnet interfaces", () => {
  it("keeps multi-address attachments together without combining different subnets or ports", () => {
    const ipv4 = { subnet_id: "ipv4-net", ip_address: "192.0.2.1" };
    const ipv6 = { subnet_id: "ipv6-net", ip_address: "2001:db8::1" };
    const ports = [
      {
        id: "port-a",
        network_id: "network-a",
        fixed_ips: [ipv4, ipv6, { ...ipv6, ip_address: "2001:db8::2" }, ipv6],
      },
      { id: "port-b", network_id: "network-a", fixed_ips: [ipv4] },
    ];
    expect(routerSubnetInterfaces(ports)).toMatchObject([
      { id: "port-a:ipv4-net", addresses: ["192.0.2.1"], families: [4] },
      {
        id: "port-a:ipv6-net",
        addresses: ["2001:db8::1", "2001:db8::2"],
        families: [6],
      },
      { id: "port-b:ipv4-net", addresses: ["192.0.2.1"], families: [4] },
    ]);
  });

  it("keeps ports with no reported subnet or address visible without guessing a family", () => {
    expect(
      routerSubnetInterfaces([
        { id: "unaddressed", network_id: "network-a", fixed_ips: [] },
        {
          id: "unresolved",
          network_id: "network-b",
          fixed_ips: [{ subnet_id: "", ip_address: "unreported" }],
        },
      ]),
    ).toMatchObject([
      { portId: "unaddressed", subnetId: null, addresses: [], families: [] },
      {
        portId: "unresolved",
        subnetId: null,
        addresses: ["unreported"],
        families: [],
      },
    ]);
  });
});
