import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  discoverNetworkCapabilities: vi.fn(),
  listQosPolicyChoices: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_QOS_EXTENSION: "qos",
  NEUTRON_QOS_FLOATING_IP_EXTENSION: "qos-fip",
  NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION: "qos-fip-network-policy",
  NEUTRON_QOS_GATEWAY_IP_EXTENSION: "qos-gateway-ip",
  NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION: "qos-port-network-policy",
}));
vi.mock("./neutron-policy-resource-choices", () => ({
  listQosPolicyChoices: mocks.listQosPolicyChoices,
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));

import { listProjectQosUsage } from "./neutron-qos-usage-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const foreign = "22222222333344448555666666666666";
const policy = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c";
const otherPolicy = "e0b0ce55-3714-4e56-a29e-293124fa9fc5";
const id = (n: number) => `01234567-89ab-4cde-8f00-${String(n).padStart(12, "0")}`;
const assigned = { id: id(1), name: "application", project_id: scope.projectId, qos_policy_id: policy };
const direct = { id: id(2), name: "direct", tenant_id: scope.projectId, qos_policy_id: policy };
const inherited = {
  id: id(3), name: "inherited", project_id: scope.projectId,
  qos_policy_id: null, qos_network_policy_id: policy, device_owner: "compute:nova",
};

describe("Neutron QoS usage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "project-token" });
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["qos", "qos-port-network-policy"],
    });
    mocks.listQosPolicyChoices.mockResolvedValue([{ id: policy }]);
  });

  it("finds network, direct, and inherited bindings while excluding overrides, internal ports, and foreign resources", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [
      assigned,
      { ...assigned, id: id(4), qos_policy_id: otherPolicy },
      { ...assigned, id: id(5), tenant_id: foreign },
      { ...assigned, id: id(6), project_id: foreign },
    ] }).mockResolvedValueOnce({ ports: [
      direct, inherited,
      { ...inherited, id: id(7), qos_policy_id: otherPolicy },
      { ...inherited, id: id(8), device_owner: "network:dhcp" },
      { ...inherited, id: id(9), device_owner: "network:router_interface" },
      { ...inherited, id: id(10), project_id: foreign },
      { ...inherited, id: id(11), qos_policy_id: policy },
    ] });
    await expect(listProjectQosUsage(scope, policy)).resolves.toEqual({
      supportsInheritance: true,
      supportsFloatingIpInheritance: false,
      floatingIps: null,
      gateways: null,
      networks: { status: "available", bindings: [{ id: assigned.id, name: assigned.name, kind: "network", binding: "network" }] },
      ports: { status: "available", bindings: [
        { id: direct.id, name: direct.name, kind: "port", binding: "direct" },
        { id: inherited.id, name: inherited.name, kind: "port", binding: "inherited" },
        { id: id(11), name: inherited.name, kind: "port", binding: "direct" },
      ] },
    });
    for (const [{ path }] of mocks.openstackRequest.mock.calls) {
      const { searchParams } = new URL(path, "https://neutron.invalid");
      expect(searchParams.get("project_id")).toBe(scope.projectId);
      expect(searchParams.has("qos_policy_id")).toBe(false);
    }
  });

  it("uses only the effective floating IP and primary gateway policies, including legacy gateway responses", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["qos", "qos-fip", "qos-fip-network-policy", "qos-gateway-ip"],
    });
    const fip = {
      id: id(20), project_id: scope.projectId, floating_ip_address: "192.0.2.10",
      qos_policy_id: null, qos_network_policy_id: policy,
    };
    const gateway = {
      id: id(21), project_id: scope.projectId, name: "primary",
      qos_policy_id: null, qos_network_policy_id: policy,
      external_gateway_info: { network_id: id(30), qos_policy_id: null },
    };
    const gatewayWith = (qosPolicy: string) => ({ ...gateway.external_gateway_info, qos_policy_id: qosPolicy });
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [] })
      .mockResolvedValueOnce({ ports: [] })
      .mockResolvedValueOnce({ floatingips: [
        fip,
        { ...fip, id: id(22), floating_ip_address: "192.0.2.11", qos_policy_id: policy },
        { ...fip, id: id(23), qos_policy_id: otherPolicy },
        { ...fip, id: id(24), project_id: foreign },
      ] }).mockResolvedValueOnce({ routers: [
        gateway,
        { ...gateway, id: id(25), qos_policy_id: undefined, qos_network_policy_id: undefined, external_gateway_info: gatewayWith(policy) },
        { ...gateway, id: id(26), qos_policy_id: otherPolicy, external_gateway_info: gatewayWith(otherPolicy) },
        { ...gateway, id: id(27), external_gateway_info: null },
        { ...gateway, id: id(28), qos_policy_id: undefined, qos_network_policy_id: undefined, external_gateway_info: { network_id: id(30) } },
        { ...gateway, id: id(29), project_id: foreign },
      ] });

    await expect(listProjectQosUsage(scope, policy)).resolves.toMatchObject({
      supportsFloatingIpInheritance: true,
      floatingIps: { status: "available", bindings: [
        { id: fip.id, name: "192.0.2.10", kind: "floating-ip", binding: "inherited" },
        { id: id(22), name: "192.0.2.11", kind: "floating-ip", binding: "direct" },
      ] },
      gateways: { status: "available", bindings: [
        { id: gateway.id, name: "primary", kind: "router", binding: "inherited" },
        { id: id(25), name: "primary", kind: "router", binding: "direct" },
      ] },
    });
    expect(mocks.openstackRequest.mock.calls[2][0].path).toContain(`/v2.0/floatingips?project_id=${scope.projectId}`);
    expect(mocks.openstackRequest.mock.calls[3][0].path).toContain(`/v2.0/routers?project_id=${scope.projectId}`);
  });

  it("leaves ambiguous gateway fields unreported and does not infer unavailable floating IP inheritance", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["qos", "qos-fip", "qos-gateway-ip"],
    });
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [] })
      .mockResolvedValueOnce({ ports: [] })
      .mockResolvedValueOnce({ floatingips: [
        { ...direct, qos_policy_id: null, qos_network_policy_id: policy },
      ] }).mockResolvedValueOnce({ routers: [
        { ...direct, qos_network_policy_id: policy, external_gateway_info: { network_id: id(1), qos_policy_id: otherPolicy } },
      ] });
    await expect(listProjectQosUsage(scope, policy)).resolves.toMatchObject({
      supportsFloatingIpInheritance: false,
      floatingIps: { status: "available", bindings: [] },
      gateways: { status: "incomplete", bindings: [] },
    });
    expect(mocks.openstackRequest.mock.calls[2][0].path).not.toContain("qos_network_policy_id");
  });

  it("follows validated continuation markers without trusting the host or query filters", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }: { path: string }) => {
      const { pathname, searchParams } = new URL(path, "https://neutron.invalid");
      expect(searchParams.get("project_id")).toBe(scope.projectId);
      if (pathname === "/v2.0/networks") return { networks: [] };
      if (searchParams.has("marker")) {
        expect(searchParams.get("marker")).toBe(direct.id);
        expect(searchParams.getAll("fields")).toContain("qos_network_policy_id");
        return { ports: [inherited] };
      }
      return {
        ports: [direct],
        ports_links: [{
          rel: "next",
          href: `https://alternate.invalid/network/v2.0/ports.json?marker=${direct.id}&project_id=${foreign}`,
        }],
      };
    });
    const result = await listProjectQosUsage(scope, policy);
    expect(result.ports.bindings.map(({ id }) => id)).toEqual([direct.id, inherited.id]);
  });

  it("keeps successful results and does not present unavailable or unreported bindings as empty", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [{ ...assigned, project_id: undefined }] })
      .mockResolvedValueOnce({
        ports: [direct],
        ports_links: [{ rel: "next", href: `/v2.0/ports?marker=${assigned.id}` }],
      });
    await expect(listProjectQosUsage(scope, policy)).resolves.toMatchObject({
      networks: { status: "incomplete", bindings: [] },
      ports: { status: "unavailable", bindings: [] },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("does not mistake an omitted direct policy for a known inherited binding", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [] })
      .mockResolvedValueOnce({ ports: [{ ...inherited, qos_policy_id: undefined }] });
    await expect(listProjectQosUsage(scope, policy)).resolves.toMatchObject({
      ports: { status: "incomplete", bindings: [] },
    });
  });

  it("does not claim inheritance when the cloud never exposes it", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["qos"] });
    mocks.openstackRequest.mockResolvedValueOnce({ networks: [] }).mockResolvedValueOnce({ ports: [direct, inherited] });
    await expect(listProjectQosUsage(scope, policy)).resolves.toMatchObject({
      supportsInheritance: false,
      ports: { status: "available", bindings: [{ id: direct.id, binding: "direct" }] },
    });
    expect(mocks.openstackRequest.mock.calls[1][0].path).not.toContain("qos_network_policy_id");
  });

  it("does not scan resources for an inaccessible policy or a stale project", async () => {
    await expect(listProjectQosUsage({ ...scope, projectId: foreign }, policy)).rejects.toThrow();
    expect(mocks.discoverNetworkCapabilities).not.toHaveBeenCalled();
    mocks.listQosPolicyChoices.mockResolvedValueOnce([]);
    await expect(listProjectQosUsage(scope, policy)).rejects.toThrow("not available in the active project");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });
});
