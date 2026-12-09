import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));

import { listSharedNeutronNetworks } from "./neutron-shared-network-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const ownerProjectId = "22222222333344448555666666666666";
const otherProjectId = "33333333444445558666777777777777";
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const network = (number: number) => ({
  id: id(number),
  name: `Shared network ${number}`,
  status: "ACTIVE",
  project_id: ownerProjectId,
  shared: true,
  subnets: [id(7)],
});

describe("Neutron shared network catalog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "project-token",
      keystoneProjectRoles: [{ name: "admin" }],
    });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
  });

  it("only returns non-owned networks with a confirmed shared flag, using either owner field", async () => {
    mocks.openstackRequest.mockResolvedValue({
      networks: [
        { ...network(1), provider_internal_property: "not returned" },
        { ...network(2), shared: false, "router:external": true },
        { ...network(3), project_id: "11111111-2222-4333-8444-555555555555", tenant_id: scope.projectId },
        { ...network(4), project_id: null },
        { ...network(5), tenant_id: otherProjectId },
        { ...network(6), shared: undefined },
        { ...network(7), project_id: undefined, tenant_id: otherProjectId, name: " ", subnets: undefined },
      ],
    });
    await expect(listSharedNeutronNetworks(scope)).resolves.toEqual([
      { id: id(1), name: "Shared network 1", status: "ACTIVE", ownerProjectId, subnetCount: 1 },
      { id: id(7), name: id(7), status: "ACTIVE", ownerProjectId: otherProjectId, subnetCount: null },
    ]);
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: "/v2.0/networks?shared=true&limit=100&sort_key=id&sort_dir=asc",
      errorMode: "throw",
    });
  });

  it("keeps the fixed shared filter on a later page and never follows upstream link hosts or filters", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        networks: [{ ...network(1), shared: false }],
        networks_links: [{
          rel: "next",
          href: `https://alternate.invalid/network/v2.0/networks.json?marker=${id(1)}&shared=false`,
        }],
      })
      .mockResolvedValueOnce({ networks: [network(2), network(2)] });
    await expect(listSharedNeutronNetworks(scope)).resolves.toMatchObject([{ id: id(2) }]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `/v2.0/networks?shared=true&limit=100&sort_key=id&sort_dir=asc&marker=${id(1)}`,
    }));
  });

  it.each([
    `/v2.0/networks?marker=${id(2)}`,
    `/v2.0/ports?marker=${id(1)}`,
  ])("rejects a continuation that does not match the page", async (href) => {
    mocks.openstackRequest.mockResolvedValue({
      networks: [network(1)], networks_links: [{ rel: "next", href }],
    });
    await expect(listSharedNeutronNetworks(scope)).rejects.toThrow("catalog pagination");
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it("rejects a repeated continuation rather than returning a partial catalog", async () => {
    mocks.openstackRequest.mockResolvedValue({
      networks: [network(1)],
      networks_links: [{ rel: "next", href: `/v2.0/networks?marker=${id(1)}` }],
    });
    await expect(listSharedNeutronNetworks(scope)).rejects.toThrow("Repeated Neutron");
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("does not read from Neutron when the project or region has changed", async () => {
    await expect(listSharedNeutronNetworks({ ...scope, projectId: otherProjectId })).rejects.toThrow();
    await expect(listSharedNeutronNetworks({ ...scope, regionId: "RegionTwo" })).rejects.toThrow();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not turn a failed list into an empty catalog", async () => {
    const error = new OpenStackRequestError(403, "Permission denied");
    mocks.openstackRequest.mockRejectedValueOnce(error);
    await expect(listSharedNeutronNetworks(scope)).rejects.toBe(error);
  });
});
