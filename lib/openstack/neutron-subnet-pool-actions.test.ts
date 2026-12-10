import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getServicePolicy: vi.fn(), discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(), listAddressScopeChoices: vi.fn(),
  listSubnetPoolChoices: vi.fn(), listVerifiedSubnetPoolShares: vi.fn(), openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_SUBNET_ALLOCATION_EXTENSION: "subnet_allocation", NEUTRON_REVISION_IF_MATCH_EXTENSION: "revision-if-match",
  NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION: "subnetpool-prefix-ops",
  NEUTRON_ADDRESS_SCOPE_EXTENSION: "address-scope", NEUTRON_RBAC_POLICIES_EXTENSION: "rbac-policies",
  NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION: "default-subnetpools",
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./neutron-policy-resource-choices", () => ({ listAddressScopeChoices: mocks.listAddressScopeChoices, listSubnetPoolChoices: mocks.listSubnetPoolChoices }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));
vi.mock("./neutron-rbac-sharing-actions", () => ({ listVerifiedSubnetPoolShares: mocks.listVerifiedSubnetPoolShares }));

import { addSubnetPoolPrefixes, createSubnetPool, deleteSubnetPool, getProjectSubnetPool, getSubnetPoolDeleteCheck, getSubnetPoolScopeChoices, listProjectSubnetPoolAllocations, removeSubnetPoolPrefix, updateSubnetPool, updateSubnetPoolAddressScope } from "./neutron-subnet-pool-actions";
import { poolLengthDefaults, subnetPoolPrefixRemovalError, subnetPoolQuotaInputSchema, subnetPoolQuotaLabel, subnetPoolSchema } from "./neutron-subnet-pool-model";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const addressScopeId = "09f8cb85-4fc7-4199-ac2f-d5ec3197738a";
const poolId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c";
const foreign = "22222222333344448555666666666666";
const input = { name: " Pool ", description: " Test ", prefixes: ["192.0.2.0/24"], ipVersion: 4, minimum: 24, defaultLength: 26, maximum: 28 } as const;
const create = { ...input, prefixes: [...input.prefixes] };
const wire = { id: poolId, name: "Pool", project_id: scope.projectId, ip_version: 4, min_prefixlen: "24", default_prefixlen: "26", max_prefixlen: "28", prefixes: input.prefixes, shared: false, is_default: false };

function session(role = "member") {
  mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "scoped-token", keystoneProjectRoles: [{ id: "role", name: role }] });
}

describe("Create Neutron subnet pool", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("creates a private non-default pool in the active project and normalizes wire prefix lengths", async () => {
    await expect(createSubnetPool(scope, { ...create, prefixes: [" 192.0.2.0/24 ", "192.0.2.0/24"] })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: "/v2.0/subnetpools", body: { subnetpool: {
        name: "Pool", description: "Test", prefixes: ["192.0.2.0/24"], min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28,
      } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ subnetpool: wire })).toMatchObject({ min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28 });
    for (const unsafe of [{ shared: true }, { is_default: true }, { project_id: foreign }, { address_scope_id: addressScopeId }]) {
      expect(() => transform({ subnetpool: { ...wire, ...unsafe } })).toThrow();
    }
  });

  it("verifies the chosen address scope by ID and IP family before binding it", async () => {
    mocks.listAddressScopeChoices.mockResolvedValueOnce([{ id: addressScopeId, ip_version: 6 }]);
    await expect(createSubnetPool(scope, { ...create, addressScopeId })).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("IPv4") } });
    mocks.listAddressScopeChoices.mockResolvedValueOnce([]);
    await expect(createSubnetPool(scope, { ...create, addressScopeId })).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("no longer available") } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.listAddressScopeChoices.mockResolvedValueOnce([{ id: addressScopeId, ip_version: 4 }]);
    await expect(createSubnetPool(scope, { ...create, addressScopeId })).resolves.toMatchObject({ ok: true });
    expect(mocks.listAddressScopeChoices).toHaveBeenLastCalledWith(scope, addressScopeId);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: { subnetpool: expect.objectContaining({ address_scope_id: addressScopeId }) },
    }));
  });

  it("writes the requested prefix quota and checks that Neutron applied it", async () => {
    await expect(createSubnetPool(scope, { ...create, defaultQuota: 128 })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: { subnetpool: expect.objectContaining({ default_quota: 128 }) },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ subnetpool: { ...wire, default_quota: "128" } })).toMatchObject({ default_quota: 128 });
    expect(() => transform({ subnetpool: { ...wire, default_quota: null } })).toThrow("requested prefix quota");
  });

  it("rejects malformed prefixes, invalid lengths or quotas, and privileged flags", async () => {
    const invalid = [
      { prefixes: [] }, { prefixes: ["192.0.2.0/24", "2001:db8::/48"] }, { prefixes: ["192.0.2.0/33"] },
      { defaultLength: 29 }, { maximum: 128 }, { shared: true }, { is_default: true }, { project_id: foreign },
      { defaultQuota: -1 }, { defaultQuota: 1.5 }, { defaultQuota: 2_147_483_648 },
    ];
    for (const fields of invalid) {
      await expect(createSubnetPool(scope, { ...create, ...fields })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires an authorized current scope and confirmed subnet-allocation support", async () => {
    await expect(createSubnetPool({ ...scope, projectId: foreign }, create)).resolves.toMatchObject({ ok: false });
    session("reader");
    await expect(createSubnetPool(scope, create)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    session();
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: [] });
    await expect(createSubnetPool(scope, create)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("suggests the widest supplied prefix in the selected family", () => {
    expect(poolLengthDefaults(["192.0.2.0/28", "198.51.100.0/26", "2001:db8::/32"], 4)).toEqual({ minimum: 26, defaultLength: 26, maximum: 32 });
    expect(poolLengthDefaults(["2001:db8::/48"], 6)).toEqual({ minimum: 48, defaultLength: 48, maximum: 128 });
  });
});

describe("Subnet pool prefix quota values", () => {
  it("distinguishes unlimited, not reported, and family-specific quota units", () => {
    expect(subnetPoolQuotaLabel(0, 4)).toBe("No limit");
    expect(subnetPoolQuotaLabel(null, 6)).toBe("No limit");
    expect(subnetPoolQuotaLabel(undefined, 4)).toBe("Not reported");
    expect(subnetPoolQuotaLabel(1024, 4)).toBe("1,024 IPv4 addresses");
    expect(subnetPoolQuotaLabel(2, 6)).toBe("2 /64 units");
  });

  it("does not interpret unsupported or malformed quota values as unlimited", () => {
    for (const default_quota of [undefined, "", "1e2", -1, 1.5]) {
      expect(subnetPoolSchema.parse({ ...wire, default_quota }).default_quota).toBeUndefined();
    }
    for (const input of ["", "1.5", "1e2", "-1", "2147483648"]) {
      expect(subnetPoolQuotaInputSchema.safeParse(input).success).toBe(false);
    }
    expect(subnetPoolQuotaInputSchema.parse(" 0 ")).toBe(0);
    expect(subnetPoolQuotaInputSchema.parse("2147483647")).toBe(2_147_483_647);
  });
});

describe("List current-project subnet pool allocations", () => {
  const subnetId = "08f18629-4ab8-4394-90f0-dcf66123bd01";
  const networkId = "e10a4489-9af7-45f2-882f-a47f7ffc8c2c";
  const foreignNetwork = "fa28e4a2-bcce-4849-bec1-dcaed997abd6";
  const foreignSubnet = "52ecd461-4713-40ae-aab3-b7238453c065";
  const subnet = { id: subnetId, network_id: networkId, subnetpool_id: poolId, ip_version: 4, name: "Subnet", cidr: "192.0.2.0/26", project_id: scope.projectId };
  const pool = { ...wire, project_id: foreign };

  beforeEach(() => {
    vi.resetAllMocks();
    session("admin");
    mocks.listSubnetPoolChoices.mockResolvedValue([pool]);
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool });
  });

  it("verifies the pool grant and follows allocation pages without disclosing foreign rows", async () => {
    const otherSubnet = { ...subnet, project_id: foreign, id: foreignSubnet, network_id: foreignNetwork };
    const second = { ...subnet, id: "dd5f07af-8bee-4587-9e03-898290a9b531", name: null, cidr: "192.0.2.64/26" };
    mocks.openstackRequest
      .mockResolvedValueOnce({ subnets: [subnet], subnets_links: [
        { rel: "next", href: `/v2.0/subnets?marker=${subnetId}&project_id=${foreign}` },
      ] })
      .mockResolvedValueOnce({ subnets: [
        second, otherSubnet, { ...subnet, tenant_id: foreign },
        { ...subnet, subnetpool_id: addressScopeId }, { ...subnet, ip_version: 6 },
      ] })
      .mockResolvedValueOnce({ networks: [{ id: networkId, name: "Project network" }, { id: foreignNetwork, name: "Foreign network" }] });

    await expect(listProjectSubnetPoolAllocations(scope, poolId)).resolves.toEqual([
      { id: subnetId, networkId, name: "Subnet", cidr: "192.0.2.0/26", networkName: "Project network" },
      { id: second.id, networkId, name: null, cidr: "192.0.2.64/26", networkName: "Project network" },
    ]);
    expect(mocks.listSubnetPoolChoices).toHaveBeenCalledExactlyOnceWith(scope, poolId);
    const requests = mocks.openstackRequest.mock.calls.map(([{ path }]) => new URL(path, "https://neutron.invalid"));
    expect(requests[2].searchParams.get("project_id")).toBe(scope.projectId);
    expect(requests[2].searchParams.get("subnetpool_id")).toBe(poolId);
    expect(requests[2].searchParams.get("marker")).toBe(subnetId);
    expect(requests[3].searchParams.getAll("id")).toEqual([networkId]);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("checks the active scope and pool visibility before listing any subnets", async () => {
    await expect(listProjectSubnetPoolAllocations({ ...scope, projectId: foreign }, poolId)).rejects.toThrow();
    expect(mocks.listSubnetPoolChoices).not.toHaveBeenCalled();
    mocks.listSubnetPoolChoices.mockResolvedValueOnce([]);
    await expect(listProjectSubnetPoolAllocations(scope, poolId)).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("keeps allocations when network names are unavailable", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnets: [subnet] }).mockRejectedValueOnce(new Error("network lookup failed"));
    await expect(listProjectSubnetPoolAllocations(scope, poolId)).resolves.toEqual([
      { id: subnetId, networkId, name: "Subnet", cidr: subnet.cidr, networkName: null },
    ]);
  });

  it("does not mistake malformed allocation responses for an empty list", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnets: { error: "invalid" } });
    await expect(listProjectSubnetPoolAllocations(scope, poolId)).rejects.toThrow();
  });
});

describe("Delete a Neutron subnet pool", () => {
  const pool = { ...wire, address_scope_id: addressScopeId, revision_number: 4 };
  const subnetId = "08f18629-4ab8-4394-90f0-dcf66123bd01";
  const networkId = "e10a4489-9af7-45f2-882f-a47f7ffc8c2c";
  const subnet = { id: subnetId, network_id: networkId, subnetpool_id: poolId, ip_version: 4, name: "Project subnet", cidr: "192.0.2.0/26", project_id: scope.projectId };
  const confirmation = { confirmation: pool.name, revision: 4 };
  const extensions = ["subnet_allocation", "revision-if-match", "default-subnetpools"];

  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions });
    mocks.openstackRequest.mockImplementation(async ({ path }) => path.startsWith("/v2.0/subnets?") ? { subnets: [] } : { subnetpool: pool });
    mocks.listVerifiedSubnetPoolShares.mockResolvedValue({ shares: [], sharedWithAll: false });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("checks all allocation pages without exposing another project's subnet information", async () => {
    session("admin");
    const otherSubnet = { ...subnet, project_id: foreign, id: "52ecd461-4713-40ae-aab3-b7238453c065", name: "Foreign subnet" };
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool })
      .mockResolvedValueOnce({ subnets: [subnet], subnets_links: [{ rel: "next", href: `/v2.0/subnets?marker=${subnetId}` }] })
      .mockResolvedValueOnce({ subnets: [otherSubnet] });
    await expect(getSubnetPoolDeleteCheck(scope, poolId)).resolves.toMatchObject({ ok: true, data: {
      isDefault: false, shared: false, ownedSubnetCount: 1, hasOtherSubnets: true,
      subnets: [{ id: subnetId, networkId, name: subnet.name, cidr: subnet.cidr }],
    } });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({ path: expect.stringContaining(`subnetpool_id=${poolId}&marker=${subnetId}`) }));
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("deletes an empty private pool and refreshes the catalog and its address scope", async () => {
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "DELETE", path: `/v2.0/subnetpools/${poolId}`, headers: { "If-Match": '"revision_number=4"' },
      invalidates: expect.arrayContaining(["/networking/subnet-pools", `/networking/address-scopes/${addressScopeId}`]),
    }));
  });

  it("rechecks allocations and grants and refuses to delete a default pool", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool }).mockResolvedValueOnce({ subnets: [subnet] });
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("still has allocated subnets") } });
    mocks.listVerifiedSubnetPoolShares.mockResolvedValueOnce({ shares: [{ targetProjectId: foreign }], sharedWithAll: false });
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("sharing grants") } });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, is_default: true } });
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("Unset this pool as the default") } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("fails closed for missing sharing or default state and unreadable dependencies", async () => {
    for (const fields of [{ shared: undefined }, { is_default: undefined }]) {
      mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, ...fields } });
      await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("verify this pool's dependencies") } });
    }
    mocks.listVerifiedSubnetPoolShares.mockRejectedValueOnce(new Error("unavailable"));
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("verify this pool's dependencies") } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires the current typed name and rejects stale or foreign pools before checking dependencies", async () => {
    await expect(deleteSubnetPool(scope, poolId, { ...confirmation, confirmation: "Wrong" })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(deleteSubnetPool(scope, poolId, { ...confirmation, revision: 3 })).resolves.toMatchObject({ ok: false, error: { status: 412 } });
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, project_id: foreign } });
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.listVerifiedSubnetPoolShares).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("surfaces a native race-time dependency conflict without claiming success", async () => {
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "conflict" } });
    await expect(deleteSubnetPool(scope, poolId, confirmation)).resolves.toMatchObject({ ok: false, error: { status: 409, message: expect.stringContaining("subnet was allocated") } });
  });
});

describe("Remove a Neutron subnet pool prefix", () => {
  const pool = { ...wire, revision_number: 4 };
  const subset = { prefix: "192.0.2.128/25", revision: 4 };

  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "revision-if-match", "subnetpool-prefix-ops"] });
    mocks.openstackRequest.mockResolvedValue({ subnetpool: pool });
    mocks.listVerifiedSubnetPoolShares.mockResolvedValue({ shares: [], sharedWithAll: false });
    mocks.executeOpenStackMutation.mockImplementation(async ({ transform }) => ({ ok: true, data: transform({ prefixes: ["192.0.2.0/25"] }) }));
  });

  it("requests only the selected CIDR and accepts the split list returned by Neutron", async () => {
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: true, data: { changed: true } });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${poolId}/remove_prefixes`, method: "PUT",
      body: { prefixes: [subset.prefix] }, headers: { "If-Match": '"revision_number=4"' },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(() => transform({ prefixes: [] })).toThrow();
  });

  it("rejects out-of-pool, last-prefix, wrong-family and unaligned requests without writing", async () => {
    for (const [prefix, reason] of [
      ["198.51.100.0/24", "fully contained"], ["192.0.2.0/24", "Keep at least one"],
      ["2001:db8::/64", "IPv4"], ["192.0.2.129/25", "network address"],
    ]) {
      await expect(removeSubnetPoolPrefix(scope, poolId, { ...subset, prefix })).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: expect.stringContaining(reason) },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("compares IPv6 CIDRs by address rather than spelling, allowing a valid subset or a whole prefix when others remain", () => {
    const ipv6 = { ip_version: 6 as const, prefixes: ["2001:db8::/48"] };
    expect(subnetPoolPrefixRemovalError("2001:0DB8:0:1::/64", ipv6)).toBeNull();
    expect(subnetPoolPrefixRemovalError("2001:db8:0:1::1/64", ipv6)).toContain("network address");
    expect(subnetPoolPrefixRemovalError("2001:db8::/48", ipv6)).toContain("Keep at least one");
    expect(subnetPoolPrefixRemovalError("2001:db8::/48", { ...ipv6, prefixes: [...ipv6.prefixes, "2001:db8:2::/48"] })).toBeNull();
  });

  it("fails closed for stale, foreign or shared pools and when grants cannot be verified", async () => {
    await expect(removeSubnetPoolPrefix(scope, poolId, { ...subset, revision: 3 })).resolves.toMatchObject({ ok: false, error: { status: 412 } });
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, project_id: foreign } });
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.listVerifiedSubnetPoolShares.mockResolvedValueOnce({ shares: [{ targetProjectId: foreign }], sharedWithAll: false });
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("shared with other projects") } });
    mocks.listVerifiedSubnetPoolShares.mockRejectedValueOnce(new Error("unavailable"));
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires prefix operations and reports an allocation conflict from Neutron", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 400 } });
    await expect(removeSubnetPoolPrefix(scope, poolId, subset)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("overlap any existing subnet") } });
  });
});

describe("Change a Neutron subnet pool's address scope", () => {
  const secondId = "08f18629-4ab8-4394-90f0-dcf66123bd01";
  const pool = { ...wire, revision_number: 4, address_scope_id: null };
  const target = { id: addressScopeId, project_id: scope.projectId, ip_version: 4 };
  const assign = { addressScopeId, previousScopeId: null, revision: 4, acknowledgeRoutingImpact: true } as const;
  const extensions = ["subnet_allocation", "address-scope", "revision-if-match", "rbac-policies"];

  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions });
    mocks.openstackRequest.mockResolvedValue({ subnetpool: pool });
    mocks.listAddressScopeChoices.mockResolvedValue([target]);
    mocks.listVerifiedSubnetPoolShares.mockResolvedValue({ shares: [], sharedWithAll: false });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("lists only address scopes of the same family owned by the active project", async () => {
    mocks.listAddressScopeChoices.mockResolvedValue([target, { ...target, project_id: foreign }, { ...target, ip_version: 6 }]);
    await expect(getSubnetPoolScopeChoices(scope, poolId)).resolves.toMatchObject({ ok: true, data: [target] });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("assigns a scope with If-Match, sends only its ID, and validates the returned assignment", async () => {
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${poolId}`, method: "PUT", body: { subnetpool: { address_scope_id: addressScopeId } },
      headers: { "If-Match": '"revision_number=4"' },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ subnetpool: { ...pool, address_scope_id: addressScopeId } })).toMatchObject({ address_scope_id: addressScopeId });
    expect(() => transform({ subnetpool: pool })).toThrow();
  });

  it("replaces and detaches the existing scope without overwriting metadata or prefixes", async () => {
    mocks.openstackRequest.mockResolvedValue({ subnetpool: { ...pool, address_scope_id: addressScopeId } });
    mocks.listAddressScopeChoices.mockResolvedValueOnce([target]).mockResolvedValueOnce([{ ...target, id: secondId }]);
    const replacing = { ...assign, previousScopeId: addressScopeId, addressScopeId: secondId };
    await expect(updateSubnetPoolAddressScope(scope, poolId, replacing)).resolves.toMatchObject({ ok: true });
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["subnet_allocation", "address-scope"] });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, address_scope_id: addressScopeId } }).mockResolvedValueOnce({ subnets: [] });
    await expect(updateSubnetPoolAddressScope(scope, poolId, { ...replacing, addressScopeId: null })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      body: { subnetpool: { address_scope_id: secondId } }, invalidates: expect.arrayContaining([`/networking/address-scopes/${addressScopeId}`, `/networking/address-scopes/${secondId}`]),
    }));
    expect(mocks.executeOpenStackMutation.mock.calls[1][0]).toMatchObject({ body: { subnetpool: { address_scope_id: null } } });
    expect(mocks.executeOpenStackMutation.mock.calls[1][0]).not.toHaveProperty("headers");
  });

  it("blocks scope removal for a network with another same-family subnet or an unreadable dependency", async () => {
    const networkId = "e10a4489-9af7-45f2-882f-a47f7ffc8c2c";
    const memberSubnet = { id: "e0b0ce55-3714-4e56-a29e-293124fa9fc5", network_id: networkId, subnetpool_id: poolId, ip_version: 4 };
    const neighbor = { ...memberSubnet, id: "52ecd461-4713-40ae-aab3-b7238453c065", subnetpool_id: null };
    const network = { id: networkId, subnets: [memberSubnet.id, neighbor.id] };
    const remove = { ...assign, previousScopeId: addressScopeId, addressScopeId: null };
    for (const rows of [[memberSubnet, neighbor], [memberSubnet]]) {
      mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, address_scope_id: addressScopeId } })
        .mockResolvedValueOnce({ subnets: [memberSubnet] }).mockResolvedValueOnce({ networks: [network] }).mockResolvedValueOnce({ subnets: rows });
      await expect(updateSubnetPoolAddressScope(scope, poolId, remove)).resolves.toMatchObject({ ok: false });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("fails closed for shared pools, unreadable grants, and foreign current scopes", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, shared: true } });
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("shared with other projects") } });
    mocks.listVerifiedSubnetPoolShares.mockResolvedValueOnce({ shares: [{ targetProjectId: foreign }], sharedWithAll: false });
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("shared with other projects") } });
    mocks.listVerifiedSubnetPoolShares.mockRejectedValueOnce(new Error("unavailable"));
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("verify this pool's sharing") } });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, address_scope_id: addressScopeId } });
    mocks.listAddressScopeChoices.mockResolvedValueOnce([{ ...target, project_id: foreign }]);
    await expect(updateSubnetPoolAddressScope(scope, poolId, { ...assign, previousScopeId: addressScopeId, addressScopeId: null })).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("own the pool's current address scope") },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects stale inputs, invalid targets, and missing routing confirmation before mutating", async () => {
    await expect(updateSubnetPoolAddressScope(scope, poolId, { ...assign, acknowledgeRoutingImpact: false } as never)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(updateSubnetPoolAddressScope(scope, poolId, { ...assign, previousScopeId: secondId })).resolves.toMatchObject({ ok: false, error: { status: 412 } });
    await expect(updateSubnetPoolAddressScope(scope, poolId, { ...assign, revision: 3 })).resolves.toMatchObject({ ok: false, error: { status: 412 } });
    mocks.listAddressScopeChoices.mockResolvedValueOnce([{ ...target, project_id: foreign }]);
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("owned by the active project") } });
    mocks.listAddressScopeChoices.mockResolvedValueOnce([{ ...target, ip_version: 6 }]);
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("IPv4") } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not try to write when the pool is foreign or the address scope extension is absent", async () => {
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, project_id: foreign } });
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    await expect(updateSubnetPoolAddressScope(scope, poolId, assign)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});

describe("Read and edit Neutron subnet pools", () => {
  const saved = { ...wire, description: "Current description", revision_number: 4, address_scope_id: addressScopeId };

  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "revision-if-match"] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
    mocks.openstackRequest.mockResolvedValue({ subnetpool: saved });
  });

  it("only reads the selected pool if visible in the active project catalog, including shared pools", async () => {
    mocks.listSubnetPoolChoices.mockResolvedValueOnce([]);
    await expect(getProjectSubnetPool(scope, poolId)).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    const shared = { ...saved, project_id: foreign };
    mocks.listSubnetPoolChoices.mockResolvedValueOnce([shared]);
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: shared });
    await expect(getProjectSubnetPool(scope, poolId)).resolves.toMatchObject({ project_id: foreign, description: saved.description });
    expect(mocks.listSubnetPoolChoices).toHaveBeenLastCalledWith(scope, poolId);
    mocks.listSubnetPoolChoices.mockResolvedValueOnce([shared]);
    await expect(getProjectSubnetPool(scope, poolId)).rejects.toThrow("Could not verify the subnet pool owner");
  });

  it("conditionally writes only changed fields and checks the updated pool identity", async () => {
    await expect(updateSubnetPool(scope, poolId, { changes: { name: " renamed ", description: " ", defaultLength: 27 }, revision: 4 })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${poolId}`, method: "PUT", headers: { "If-Match": '"revision_number=4"' },
      body: { subnetpool: { name: "renamed", description: "", default_prefixlen: 27 } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(() => transform({ subnetpool: { ...saved, id: addressScopeId } })).toThrow();
    expect(() => transform({ subnetpool: { ...saved, project_id: foreign } })).toThrow();
  });

  it("rejects stale input before PUT and preserves Neutron's conditional conflict without retrying", async () => {
    const changes = { minimum: 25, maximum: 27 };
    await expect(updateSubnetPool(scope, poolId, { changes, revision: 3 })).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 412, requestId: "req-conflict" } });
    await expect(updateSubnetPool(scope, poolId, { changes, revision: 4 })).resolves.toMatchObject({
      ok: false, error: { status: 412, requestId: "req-conflict", message: expect.stringContaining("changed while") },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });

  it("clears the quota with zero while preserving other pool settings", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, default_quota: 128 } });
    await expect(updateSubnetPool(scope, poolId, {
      changes: { defaultQuota: 0 }, previousQuota: 128, revision: 4,
    })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${poolId}`, headers: { "If-Match": '"revision_number=4"' },
      body: { subnetpool: { default_quota: 0 } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ subnetpool: { ...saved, default_quota: null } })).toMatchObject({ default_quota: null });
    expect(() => transform({ subnetpool: saved })).toThrow("requested prefix quota");
  });

  it("rejects stale, unknown, and unauthorized quota changes", async () => {
    const changes = { defaultQuota: 128 };
    await expect(updateSubnetPool(scope, poolId, { changes })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    await expect(updateSubnetPool(scope, poolId, { changes, previousQuota: null })).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, default_quota: 256 } });
    await expect(updateSubnetPool(scope, poolId, { changes, previousQuota: 64 })).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, project_id: foreign, default_quota: null } });
    await expect(updateSubnetPool(scope, poolId, { changes, previousQuota: null })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("validates partial bounds against the current pool and does not send unsupported revision headers", async () => {
    await expect(updateSubnetPool(scope, poolId, { changes: { maximum: 25 } })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(updateSubnetPool(scope, poolId, { changes: { maximum: 33 } })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    await updateSubnetPool(scope, poolId, { changes: { maximum: 30 }, revision: 4 });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation.mock.calls[0][0]).not.toHaveProperty("headers");
  });

  it("rejects editing a recipient pool or changing separate pool properties", async () => {
    session("admin");
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, project_id: foreign } });
    await expect(updateSubnetPool(scope, poolId, { changes: { name: "not ours" } })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    for (const changes of [{ is_default: true }, { shared: true }, { prefixes: [] }, { addressScopeId }, {}]) {
      await expect(updateSubnetPool(scope, poolId, { changes } as never)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("appends only the submitted prefixes through the native extension and accepts canonical merges", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "subnetpool-prefix-ops"] });
    mocks.executeOpenStackMutation.mockImplementationOnce(async ({ transform }) => ({ ok: true, data: transform({ prefixes: [...wire.prefixes, "198.51.100.0/24"] }) }));
    await expect(addSubnetPoolPrefixes(scope, poolId, [" 198.51.100.0/25 ", "198.51.100.128/25", "198.51.100.0/25"])).resolves.toMatchObject({ ok: true, data: { changed: true } });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${poolId}/add_prefixes`, method: "PUT",
      body: { prefixes: ["198.51.100.0/25", "198.51.100.128/25"] },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ prefixes: ["192.0.2.0/23"] })).toEqual({ changed: true });
    expect(() => transform({})).toThrow();
  });

  it("reports no new address space when Neutron returns the same prefixes in a different order", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "subnetpool-prefix-ops"] });
    const prefixes = ["10.10.0.0/16", "192.0.2.0/24"];
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, prefixes } });
    mocks.executeOpenStackMutation.mockImplementationOnce(async ({ transform }) => ({ ok: true, data: transform({ prefixes: prefixes.toReversed() }) }));
    await expect(addSubnetPoolPrefixes(scope, poolId, ["10.10.0.0/24"])).resolves.toMatchObject({
      ok: true, data: { changed: false }, message: expect.stringContaining("already covers"),
    });
  });

  it("rejects adding prefixes when unsupported, invalid, or the pool belongs to another project", async () => {
    const prefixes = ["198.51.100.0/24"];
    await expect(addSubnetPoolPrefixes(scope, poolId, prefixes)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["subnet_allocation", "subnetpool-prefix-ops"] });
    await expect(addSubnetPoolPrefixes(scope, poolId, [])).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(addSubnetPoolPrefixes(scope, poolId, ["2001:db8::/48"])).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("IPv4") } });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...saved, project_id: foreign } });
    await expect(addSubnetPoolPrefixes(scope, poolId, prefixes)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
