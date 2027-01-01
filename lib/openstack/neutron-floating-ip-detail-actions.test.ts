import { beforeEach, describe, expect, it, vi } from "vitest";
import { mutationErrorForStatus, mutationFailure } from "@/lib/mutations";
import {
  changeFloatingIpDetails,
  type FloatingIpDetailChange,
} from "./neutron-floating-ip-detail-actions";

const mocks = vi.hoisted(() => ({
  guardMutationContext: vi.fn(),
  discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/openstack/capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_REVISION_IF_MATCH_EXTENSION: "revision-if-match",
  NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION: "floating-ip-port-forwarding",
  NEUTRON_QOS_FLOATING_IP_EXTENSION: "qos-fip",
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "697ebc63-0543-45a9-a43e-58db10001200";
const portId = "697ebc63-0543-45a9-a43e-58db10001201";
const networkId = "697ebc63-0543-45a9-a43e-58db10001202";
const fixedIpAddress = "192.0.2.21";
const path = `/v2.0/floatingips/${id}`;
const fip = {
  id,
  project_id: scope.projectId,
  floating_ip_address: "203.0.113.11",
  revision_number: 7,
  port_id: portId,
  fixed_ip_address: fixedIpAddress,
};
const port = {
  id: portId,
  project_id: scope.projectId,
  network_id: networkId,
  device_owner: "compute:nova",
  fixed_ips: [{ ip_address: "192.0.2.22" }, { ip_address: fixedIpAddress }],
};
const metadata = {
  kind: "metadata",
  description: "egress",
  revision: 7,
} as const;
const release = { kind: "release", revision: 7 } as const;
const association = {
  kind: "association",
  revision: 7,
  target: { portId, fixedIpAddress },
} as const;
const change = (input: FloatingIpDetailChange) =>
  changeFloatingIpDetails(scope, id, input);
let reads: Map<string, unknown>;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guardMutationContext.mockResolvedValue({
    ok: true,
    context: { scope },
  });
  mocks.discoverNetworkCapabilities.mockResolvedValue({
    discoveryStatus: "available",
    extensions: ["revision-if-match", "floating-ip-port-forwarding", "qos-fip"],
  });
  reads = new Map<string, unknown>([
    [path, { floatingip: fip }],
    [`${path}/port_forwardings?limit=1`, { port_forwardings: [] }],
    [`/v2.0/ports/${portId}`, { port }],
    [
      `/v2.0/networks/${networkId}`,
      { network: { id: networkId, "router:external": false } },
    ],
  ]);
  mocks.openstackRequest.mockImplementation(async ({ path }) => {
    if (!reads.has(path)) throw new Error(`Unexpected read: ${path}`);
    return reads.get(path);
  });
  mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
});

describe("Floating IP detail changes", () => {
  it("preserves the exact fixed IP when saving metadata and allows clearing QoS", async () => {
    await expect(
      change({ ...metadata, qosPolicyId: null }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path,
        method: "PUT",
        headers: { "If-Match": '"revision_number=7"' },
        body: {
          floatingip: {
            description: "egress",
            qos_policy_id: null,
            port_id: portId,
            fixed_ip_address: fixedIpAddress,
          },
        },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform({ floatingip: fip })).toBe(null);
    expect(() =>
      transform({ floatingip: { ...fip, fixed_ip_address: "192.0.2.22" } }),
    ).toThrow();
  });

  it("does not specify an association for an unassociated metadata edit", async () => {
    reads.set(path, {
      floatingip: { ...fip, port_id: null, fixed_ip_address: null },
    });
    await expect(change(metadata)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        body: { floatingip: { description: "egress" } },
      }),
    );
  });

  it("validates the exact eligible port address and sends only the association", async () => {
    reads.set(path, {
      floatingip: { ...fip, port_id: null, fixed_ip_address: null },
    });
    await expect(change(association)).resolves.toMatchObject({ ok: true });
    expect(
      mocks.openstackRequest.mock.calls.map(([request]) => request.path),
    ).toEqual([
      path,
      `${path}/port_forwardings?limit=1`,
      `/v2.0/ports/${portId}`,
      `/v2.0/networks/${networkId}`,
    ]);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        headers: { "If-Match": '"revision_number=7"' },
        body: {
          floatingip: { port_id: portId, fixed_ip_address: fixedIpAddress },
        },
      }),
    );
  });

  it("disassociates only when explicitly requested", async () => {
    await expect(
      change({ ...association, target: null }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ body: { floatingip: { port_id: null } } }),
    );
  });

  it.each([
    ["changed revision", { revision_number: 8 }],
    ["missing revision", { revision_number: undefined }],
    ["incomplete association", { fixed_ip_address: null }],
    ["another project", { project_id: "project-b" }],
    ["conflicting owner fields", { tenant_id: "project-b" }],
  ])("blocks a metadata update with %s", async (_reason, overrides) => {
    reads.set(path, { floatingip: { ...fip, ...overrides } });
    await expect(change(metadata)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    ["no revision checks", [], metadata],
    [
      "no QoS support",
      ["revision-if-match"],
      { ...metadata, qosPolicyId: null },
    ],
  ] as const)("blocks writes with %s", async (_reason, extensions, input) => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      extensions,
    });
    await expect(change(input)).resolves.toMatchObject({ ok: false });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an address missing from the port",
      `/v2.0/ports/${portId}`,
      { port: { ...port, fixed_ips: [] } },
    ],
    [
      "a port owned by another project",
      `/v2.0/ports/${portId}`,
      { port: { ...port, project_id: "project-b" } },
    ],
    [
      "an external network",
      `/v2.0/networks/${networkId}`,
      { network: { id: networkId, "router:external": true } },
    ],
  ])("refuses to associate with %s", async (_reason, route, payload) => {
    reads.set(route, payload);
    await expect(change(association)).resolves.toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires a fresh revision and no forwarding rules for release", async () => {
    reads.set(`${path}/port_forwardings?limit=1`, {
      port_forwardings: [{ id: "rule" }],
    });
    await expect(change(release)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    reads.set(`${path}/port_forwardings?limit=1`, { port_forwardings: [] });
    await expect(change(release)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path,
        method: "DELETE",
        headers: { "If-Match": '"revision_number=7"' },
        invalidates: ["/networking/floating-ips", "/networking/topology"],
        removedResource: { kind: "floating-ip", id },
      }),
    );
  });

  it("does not retry after the reviewed revision changes between read and write", async () => {
    mocks.executeOpenStackMutation.mockResolvedValue(
      mutationFailure(
        mutationErrorForStatus(412, "release this floating IP"),
        scope,
      ),
    );
    await expect(change(release)).resolves.toMatchObject({
      ok: false,
      error: {
        status: 412,
        message: expect.stringContaining("review the current details"),
      },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });
});
