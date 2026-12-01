import { beforeEach, describe, expect, it, vi } from "vitest";
import { mutationErrorForStatus, mutationFailure } from "@/lib/mutations";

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
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import {
  allocateNovaFloatingIpAction,
  changeNovaFloatingIpAssociationAction,
} from "./nova-floating-ip-actions";

const scope = {
  projectId: "6ee67396f01c4637868abccef2ac538f",
  regionId: "RegionOne",
};
const serverId = "a56830e3-7a87-4039-a993-9d8dfe6a2afd";
const firstPort = "27b62df3-771d-432a-ab56-f3087ea5327b";
const portId = "62426887-924e-4cdc-b053-e0ea3e230dc8";
const floatingIpId = "47040d90-6396-47ab-8fd5-d0971b764db3";
const floatingIpAddress = "203.0.113.11";
const fixedIpAddress = "10.20.30.17";
const networkId = "196b5b5b-1c3e-4464-97cd-291762d9b677";
const subnetId = "041c2ab3-6eb3-4ad0-88d1-80fd2652820a";
const base = { portId, fixedIpAddress, floatingIpId };
const server = {
  id: serverId,
  tenant_id: scope.projectId,
  status: "ACTIVE",
  locked: false,
  "OS-EXT-STS:task_state": null,
};
const port = {
  id: portId,
  device_owner: "compute:nova",
  device_id: serverId,
  project_id: scope.projectId,
  fixed_ips: [{ ip_address: "10.20.30.16" }, { ip_address: fixedIpAddress }],
};
const fip = {
  id: floatingIpId,
  project_id: scope.projectId,
  floating_ip_address: floatingIpAddress,
  port_id: null,
  fixed_ip_address: null,
  router_id: null,
  revision_number: 14,
  port_forwardings: [],
};
const bound = { ...fip, port_id: portId, fixed_ip_address: fixedIpAddress };
const route = {
  server: `/servers/${serverId}`,
  interface: `/servers/${serverId}/os-interface/${portId}`,
  port: `/v2.0/ports/${portId}`,
  fip: `/v2.0/floatingips/${floatingIpId}`,
};
const allocate = () =>
  allocateNovaFloatingIpAction(scope, serverId, {
    portId,
    fixedIpAddress,
    floatingNetworkId: networkId,
    subnetId,
  });
const associate = () =>
  changeNovaFloatingIpAssociationAction(scope, serverId, {
    ...base,
    action: "associate",
  });
const detach = () =>
  changeNovaFloatingIpAssociationAction(scope, serverId, {
    ...base,
    action: "disassociate",
  });
const release = () =>
  changeNovaFloatingIpAssociationAction(scope, serverId, {
    ...base,
    action: "release",
    floatingIpAddress,
  });

let reads: Map<string, unknown>;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.guardMutationContext.mockResolvedValue({
    ok: true,
    context: { scope },
  });
  mocks.discoverNetworkCapabilities.mockResolvedValue({
    discoveryStatus: "available",
    extensions: ["revision-if-match", "floating-ip-port-forwarding"],
  });
  mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  reads = new Map<string, unknown>([
    [route.server, { server }],
    [
      route.interface,
      { interfaceAttachment: { port_id: portId, fixed_ips: port.fixed_ips } },
    ],
    [route.port, { port }],
    [route.fip, { floatingip: fip }],
    [
      `/v2.0/networks/${networkId}`,
      { network: { id: networkId, "router:external": true } },
    ],
    [
      `/v2.0/subnets/${subnetId}`,
      {
        subnet: {
          id: subnetId,
          network_id: networkId,
          ip_version: 4,
          cidr: "203.0.113.0/24",
        },
      },
    ],
  ]);
  mocks.openstackRequest.mockImplementation(async ({ path }) => {
    if (!reads.has(path)) throw new Error(`Unexpected read: ${path}`);
    return reads.get(path);
  });
});

describe("Nova Floating IP actions", () => {
  it("associates an existing address with exactly the selected port and fixed IP", async () => {
    await expect(associate()).resolves.toMatchObject({ ok: true });
    expect(
      mocks.openstackRequest.mock.calls.map(([request]) => request.path),
    ).toEqual([route.server, route.interface, route.port, route.fip]);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope,
        serviceName: "neutron",
        method: "PUT",
        path: route.fip,
        headers: { "If-Match": '"revision_number=14"' },
        body: {
          floatingip: { port_id: portId, fixed_ip_address: fixedIpAddress },
        },
        invalidates: expect.arrayContaining([
          "/compute/instances",
          `/compute/instances/${serverId}/interfaces`,
          "/networking/floating-ips",
        ]),
      }),
    );
  });

  it("allocates and binds a new address from the selected subnet in one POST", async () => {
    await expect(allocate()).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope,
        serviceName: "neutron",
        method: "POST",
        path: "/v2.0/floatingips",
        body: {
          floatingip: {
            project_id: scope.projectId,
            floating_network_id: networkId,
            subnet_id: subnetId,
            port_id: portId,
            fixed_ip_address: fixedIpAddress,
          },
        },
      }),
    );
  });

  it("either detaches without releasing, or releases the exact selected address in one request", async () => {
    reads.set(route.fip, { floatingip: bound });
    await expect(detach()).resolves.toMatchObject({ ok: true });
    await expect(release()).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(2);
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: "PUT",
        body: { floatingip: { port_id: null } },
      }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: "DELETE",
        path: route.fip,
        headers: { "If-Match": '"revision_number=14"' },
        removedResource: { kind: "floating-ip", id: floatingIpId },
      }),
    );
  });

  it.each([
    {
      path: route.server,
      payload: { server: { ...server, tenant_id: "wrong-project" } },
    },
    { path: route.server, payload: { server: { ...server, locked: true } } },
    {
      path: route.server,
      payload: { server: { ...server, "OS-EXT-STS:task_state": "migrating" } },
    },
    {
      path: route.interface,
      payload: {
        interfaceAttachment: { port_id: firstPort, fixed_ips: port.fixed_ips },
      },
    },
    {
      path: route.interface,
      payload: { interfaceAttachment: { port_id: portId, fixed_ips: [] } },
    },
    {
      path: route.port,
      payload: { port: { ...port, device_id: "other-instance" } },
    },
    {
      path: route.port,
      payload: { port: { ...port, project_id: "wrong-project" } },
    },
    {
      path: route.port,
      payload: { port: { ...port, device_owner: "network:router_interface" } },
    },
    { path: route.port, payload: { port: { ...port, fixed_ips: [] } } },
  ])(
    "fails closed if the target cannot be confirmed: $path",
    async ({ path, payload }) => {
      reads.set(path, payload);
      await expect(associate()).resolves.toMatchObject({ ok: false });
      await expect(allocate()).resolves.toMatchObject({ ok: false });
      await expect(release()).resolves.toMatchObject({ ok: false });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    { port_id: firstPort },
    { fixed_ip_address: "10.20.30.16" },
    { floating_ip_address: "203.0.113.12" },
    { port_forwardings: [{ id: "rule" }] },
  ])(
    "never releases a changed association or an address with forwarding rules: %j",
    async (changed) => {
      reads.set(route.fip, { floatingip: { ...bound, ...changed } });
      await expect(release()).resolves.toMatchObject({
        ok: false,
        error: { code: "conflict" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("does not retry or fall back to detach after Neutron detects a stale revision", async () => {
    reads.set(route.fip, { floatingip: bound });
    mocks.executeOpenStackMutation.mockResolvedValue(
      mutationFailure(
        mutationErrorForStatus(412, "release this floating IP"),
        scope,
      ),
    );
    await expect(release()).resolves.toMatchObject({
      ok: false,
      error: { status: 412 },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
