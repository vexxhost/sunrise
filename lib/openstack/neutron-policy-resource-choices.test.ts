import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  openstackRequest: vi.fn(),
  discoverNetworkCapabilities: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_RBAC_POLICIES_EXTENSION: "rbac-policies",
  NEUTRON_RBAC_SECURITY_GROUPS_EXTENSION: "rbac-security-groups",
  NEUTRON_SECURITY_GROUP_EXTENSION: "security-group",
  NEUTRON_QOS_EXTENSION: "qos",
  NEUTRON_SUBNET_ALLOCATION_EXTENSION: "subnet_allocation",
  NEUTRON_RBAC_SUBNET_POOL_EXTENSION: "rbac-subnetpool",
  NEUTRON_ADDRESS_SCOPE_EXTENSION: "address-scope",
  NEUTRON_RBAC_ADDRESS_SCOPE_EXTENSION: "rbac-address-scope",
}));

import { listAddressScopeChoices, listPortSecurityGroupChoices, listQosPolicyChoices, listSubnetPoolChoices } from "./neutron-policy-resource-choices";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const owner = "22222222333344448555666666666666";
const unrelated = "33333333444445558666777777777777";
const owned = { id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c", project_id: scope.projectId, name: "web" };
const shared = { id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a", tenant_id: owner, name: "web" };
const global = { id: "52ecd461-4713-40ae-aab3-b7238453c065", project_id: owner, name: "global" };
const other = { id: "e0b0ce55-3714-4e56-a29e-293124fa9fc5", project_id: unrelated, name: "other" };
const policy = {
  id: "e10a4489-9af7-45f2-882f-a47f7ffc8c2c",
  object_type: "security_group",
  object_id: shared.id,
  action: "access_as_shared",
  project_id: owner,
  target_tenant: scope.projectId,
};

function useRole(name: string) {
  mocks.getSession.mockResolvedValue({
    ...scope,
    keystoneProjectToken: "project-token",
    keystoneProjectRoles: [{ id: "role", name }],
  });
}

describe("address scope choices for subnet pools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useRole("admin");
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["address-scope", "rbac-address-scope", "rbac-policies"] });
  });

  it("includes only scopes owned by the active project or verified against a matching grant", async () => {
    const ownScope = { ...owned, ip_version: 6 as const };
    const recipientScope = { ...shared, ip_version: 4 as const };
    const unrelatedScope = { ...other, ip_version: 4 as const };
    mocks.openstackRequest.mockResolvedValueOnce({ address_scopes: [ownScope, unrelatedScope] })
      .mockResolvedValueOnce({ rbac_policies: [{ ...policy, object_type: "address_scope" }] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ address_scopes: [recipientScope, unrelatedScope] });
    await expect(listAddressScopeChoices(scope)).resolves.toEqual([ownScope, recipientScope]);
  });

  it("cannot select an admin-visible foreign address scope after its grant was revoked", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ address_scopes: [{ ...shared, ip_version: 4 }] })
      .mockResolvedValue({ rbac_policies: [] });
    await expect(listAddressScopeChoices(scope, shared.id)).resolves.toEqual([]);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(3);
  });
});

describe("subnet pool choices", () => {
  const metadata = { ip_version: 4, min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28, address_scope_id: null };
  const pool = { ...owned, ...metadata };
  const recipientPool = { ...shared, ...metadata };
  const publicPool = { ...global, ...metadata };
  const hiddenPool = { ...other, ...metadata };
  const grant = { ...policy, object_type: "subnetpool" };

  beforeEach(() => {
    vi.resetAllMocks();
    useRole("admin");
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "rbac-policies", "rbac-subnetpool"] });
  });

  it("includes owned, targeted, and wildcard pools while excluding unrelated admin-visible rows", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      subnetpools: [{ ...pool, min_prefixlen: "24", default_prefixlen: "26", max_prefixlen: "28" }, hiddenPool],
    })
      .mockResolvedValueOnce({ rbac_policies: [grant, { ...grant, object_id: hiddenPool.id, target_project: unrelated }] })
      .mockResolvedValueOnce({ rbac_policies: [{ ...grant, object_id: publicPool.id, target_tenant: "*" }] })
      .mockResolvedValueOnce({ subnetpools: [recipientPool, publicPool, hiddenPool] });
    await expect(listSubnetPoolChoices(scope)).resolves.toEqual([pool, recipientPool, publicPool]);
    const query = new URL(mocks.openstackRequest.mock.calls[0][0].path, "https://neutron.invalid");
    expect(query.searchParams.getAll("fields")).toEqual(expect.arrayContaining(Object.keys(metadata)));
    expect(query.searchParams.get("project_id")).toBe(scope.projectId);
  });

  it("supports the typed probe in older OVN and does not widen exact pool verification", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "rbac-policies"] });
    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [] }).mockResolvedValueOnce({ subnetpools: [] })
      .mockResolvedValueOnce({ rbac_policies: [grant] }).mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ subnetpools: [recipientPool, hiddenPool] });
    await expect(listSubnetPoolChoices(scope, shared.id)).resolves.toEqual([recipientPool]);
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: expect.stringContaining("object_type=subnetpool&fields=object_type"),
    }));
    const query = new URL(mocks.openstackRequest.mock.calls[2][0].path, "https://neutron.invalid");
    expect(query.searchParams.get("object_id")).toBe(shared.id);
  });

  it("only returns project-visible subnet pools associated with the requested address scope", async () => {
    const addressScopeId = "08f18629-4ab8-4394-90f0-dcf66123bd01";
    const ownedMatch = { ...pool, address_scope_id: addressScopeId };
    const hiddenMatch = { ...hiddenPool, address_scope_id: addressScopeId };
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpools: [ownedMatch, hiddenMatch] })
      .mockResolvedValueOnce({ rbac_policies: [grant] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ subnetpools: [recipientPool, hiddenMatch] });
    await expect(listSubnetPoolChoices(scope, undefined, addressScopeId)).resolves.toEqual([ownedMatch]);
    for (const index of [0, 3]) {
      const { searchParams } = new URL(mocks.openstackRequest.mock.calls[index][0].path, "https://neutron.invalid");
      expect(searchParams.get("address_scope_id")).toBe(addressScopeId);
    }
  });

  it("requires subnet allocation support and rejects invalid family bounds", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: [] });
    await expect(listSubnetPoolChoices(scope)).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpools: [{ ...pool, max_prefixlen: 40 }] });
    await expect(listSubnetPoolChoices(scope)).rejects.toThrow();
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpools: [{ ...pool, default_prefixlen: "26.5" }] });
    await expect(listSubnetPoolChoices(scope)).rejects.toThrow();
  });
});

describe("port security group choices", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useRole("admin");
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["security-group", "rbac-security-groups", "rbac-policies"],
    });
  });

  it("uses targeted and wildcard grants without exposing unrelated resources to scoped admins", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ security_groups: [owned, other] })
      .mockResolvedValueOnce({ rbac_policies: [
        policy,
        { ...policy, object_id: other.id, target_project: unrelated },
        { ...policy, object_id: other.id, project_id: owner },
      ] })
      .mockResolvedValueOnce({ rbac_policies: [
        { ...policy, object_id: global.id, target_tenant: "*" },
        { ...policy, object_id: other.id, object_type: "address_group" },
      ] })
      .mockResolvedValueOnce({ security_groups: [shared, global, other] });
    await expect(listPortSecurityGroupChoices(scope)).resolves.toEqual([owned, shared, global]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: expect.stringContaining(`id=${shared.id}`),
    }));
    expect(mocks.openstackRequest.mock.calls[0][0].path).toContain(`project_id=${scope.projectId}`);
  });

  it("uses Neutron's recipient catalog for a member without reading RBAC policy rows", async () => {
    useRole("member");
    mocks.openstackRequest.mockResolvedValueOnce({ security_groups: [owned, shared] });
    await expect(listPortSecurityGroupChoices(scope)).resolves.toEqual([owned, shared]);
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
    expect(mocks.openstackRequest.mock.calls[0][0].path).not.toContain("project_id=");
  });

  it("follows all owned, targeted, wildcard, and shared lookup pages without widening filters", async () => {
    const laterOwned = { ...owned, id: "08f18629-4ab8-4394-90f0-dcf66123bd01" };
    const wildcard = { ...policy, target_tenant: "*", object_id: global.id };
    const next = (path: string, marker: string) => [{
      rel: "next",
      href: `https://alternate.invalid/network${path}.json?marker=${marker}&project_id=${unrelated}&target_project=${unrelated}&id=${other.id}`,
    }];
    mocks.openstackRequest.mockImplementation(async ({ path }: { path: string }) => {
      const { pathname, searchParams } = new URL(path, "https://neutron.invalid");
      const marker = searchParams.get("marker");
      if (pathname === "/v2.0/rbac-policies") {
        expect(searchParams.get("object_type")).toBe("security_group");
        expect(searchParams.get("action")).toBe("access_as_shared");
        expect(searchParams.has("project_id")).toBe(false);
        const target = searchParams.get("target_project");
        expect([scope.projectId, "*"]).toContain(target);
        if (marker) {
          expect(marker).toBe(policy.id);
          return { rbac_policies: [{
            ...(target === "*" ? wildcard : policy),
            id: "f1982702-40eb-4bcf-8b64-ecd6b6ebbcfd",
          }] };
        }
        return {
          rbac_policies: [{ ...policy, action: "invalid" }],
          rbac_policies_links: next(pathname, policy.id),
        };
      }
      expect(pathname).toBe("/v2.0/security-groups");
      expect(searchParams.getAll("fields")).toEqual(["id", "name", "project_id", "tenant_id"]);
      if (searchParams.has("project_id")) {
        expect(searchParams.get("project_id")).toBe(scope.projectId);
        expect(searchParams.has("id")).toBe(false);
        return marker ? { security_groups: [laterOwned] } : {
          security_groups: [owned],
          security_groups_links: next(pathname, owned.id),
        };
      }
      expect(searchParams.getAll("id")).toEqual([shared.id, global.id]);
      return marker ? { security_groups: [global, other] } : {
        security_groups: [shared],
        security_groups_links: next(pathname, shared.id),
      };
    });
    await expect(listPortSecurityGroupChoices(scope)).resolves.toEqual([owned, laterOwned, shared, global]);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(8);
  });

  it("follows the member catalog without adding a project filter and rejects a repeated marker", async () => {
    useRole("member");
    const first = {
      security_groups: [owned],
      security_groups_links: [{ rel: "next", href: `/v2.0/security-groups?marker=${owned.id}&project_id=${unrelated}` }],
    };
    mocks.openstackRequest.mockResolvedValueOnce(first).mockResolvedValueOnce({ security_groups: [shared] });
    await expect(listPortSecurityGroupChoices(scope)).resolves.toEqual([owned, shared]);
    const next = mocks.openstackRequest.mock.calls[1][0].path;
    expect(next).toContain(`marker=${owned.id}`);
    expect(next).not.toContain("project_id=");

    mocks.openstackRequest.mockResolvedValue(first);
    await expect(listPortSecurityGroupChoices(scope)).rejects.toThrow("Repeated Neutron catalog page marker.");
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(4);
  });

  it("keeps the catalog owner-only when the extension is not available", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["security-group"] });
    mocks.openstackRequest.mockResolvedValueOnce({ security_groups: [owned, other] });
    await expect(listPortSecurityGroupChoices(scope)).resolves.toEqual([owned]);
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it("rejects stale project selections before contacting Neutron", async () => {
    await expect(listPortSecurityGroupChoices({ ...scope, projectId: unrelated })).rejects.toThrow();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.discoverNetworkCapabilities).not.toHaveBeenCalled();
  });
});

describe("QoS policy choices", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useRole("admin");
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["qos", "rbac-policies"],
    });
  });

  it("uses only owned policies and actual grants, even for an admin", async () => {
    const granted = { ...policy, object_type: "qos_policy" };
    mocks.openstackRequest.mockResolvedValueOnce({ policies: [owned, other] })
      .mockResolvedValueOnce({ rbac_policies: [granted, { ...granted, object_id: other.id, target_tenant: unrelated }] })
      .mockResolvedValueOnce({ rbac_policies: [{ ...granted, object_id: global.id, target_tenant: "*" }] })
      .mockResolvedValueOnce({ policies: [shared, global, other] });
    await expect(listQosPolicyChoices(scope)).resolves.toEqual([owned, shared, global]);
    expect(mocks.openstackRequest.mock.calls[0][0].path).toContain(`/v2.0/qos/policies?fields=id&fields=name&fields=project_id&fields=tenant_id&project_id=${scope.projectId}`);
    expect(mocks.openstackRequest.mock.calls[1][0].path).toContain("object_type=qos_policy");
    expect(mocks.openstackRequest.mock.calls[3][0].path).toContain(`id=${shared.id}&id=${global.id}`);
  });

  it("follows native QoS policy collection pagination", async () => {
    useRole("member");
    mocks.openstackRequest.mockResolvedValueOnce({
      policies: [owned],
      policies_links: [{ rel: "next", href: `/v2.0/qos/policies?marker=${owned.id}&project_id=${unrelated}` }],
    }).mockResolvedValueOnce({ policies: [shared] });
    await expect(listQosPolicyChoices(scope)).resolves.toEqual([owned, shared]);
    expect(mocks.openstackRequest.mock.calls[1][0].path).toContain(`marker=${owned.id}`);
    expect(mocks.openstackRequest.mock.calls[1][0].path).not.toContain("project_id=");
  });

  it("limits a detail lookup to the exact QoS policy ID in both catalogs", async () => {
    const granted = { ...policy, object_type: "qos_policy" };
    mocks.openstackRequest.mockResolvedValueOnce({ policies: [owned, other] })
      .mockResolvedValueOnce({ rbac_policies: [granted, { ...granted, object_id: other.id }] })
      .mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce({ policies: [shared, other] });
    await expect(listQosPolicyChoices(scope, shared.id)).resolves.toEqual([shared]);
    expect(mocks.openstackRequest.mock.calls[0][0].path).toContain(`id=${shared.id}`);
    expect(mocks.openstackRequest.mock.calls[1][0].path).toContain(`object_id=${shared.id}`);
    expect(mocks.openstackRequest.mock.calls[2][0].path).toContain(`object_id=${shared.id}`);
    expect(mocks.openstackRequest.mock.calls[3][0].path).toContain(`id=${shared.id}`);
    expect(mocks.openstackRequest.mock.calls[3][0].path).not.toContain(other.id);
  });
});
