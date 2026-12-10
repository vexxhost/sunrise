import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getServicePolicy: vi.fn(), discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(), listAddressScopeChoices: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({ discoverNetworkCapabilities: mocks.discoverNetworkCapabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION: "subnet_allocation" }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./neutron-policy-resource-choices", () => ({ listAddressScopeChoices: mocks.listAddressScopeChoices }));

import { createSubnetPool } from "./neutron-subnet-pool-actions";
import { poolLengthDefaults } from "./neutron-subnet-pool-model";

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

  it("rejects malformed or mixed-family prefixes, invalid lengths, or privileged flags", async () => {
    const invalid = [
      { prefixes: [] }, { prefixes: ["192.0.2.0/24", "2001:db8::/48"] }, { prefixes: ["192.0.2.0/33"] },
      { defaultLength: 29 }, { maximum: 128 }, { shared: true }, { is_default: true }, { project_id: foreign },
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
