import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(), getServicePolicy: vi.fn(), discoverNetworkCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(), openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_SUBNET_ALLOCATION_EXTENSION: "subnet_allocation", NEUTRON_REVISION_IF_MATCH_EXTENSION: "revision-if-match",
  NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION: "default-subnetpools",
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));

import { changeSubnetPoolDefault, getSubnetPoolDefaultCheck } from "./neutron-subnet-pool-default-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const foreign = "22222222333344448555666666666666";
const pool = { id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a", name: "Private pool", project_id: scope.projectId,
  ip_version: 4, min_prefixlen: 24, default_prefixlen: 26, max_prefixlen: 28, revision_number: 4, is_default: false };
const current = { ...pool, id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c", name: "Existing default", is_default: true };
const change = { isDefault: true, confirmation: pool.name, revision: 4 };
const extensions = ["subnet_allocation", "revision-if-match", "default-subnetpools"];

function session(role = "admin") {
  mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "scoped-token", keystoneProjectRoles: [{ id: "role", name: role }] });
}

describe("Default subnet pool management", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    session();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions });
    mocks.openstackRequest.mockImplementation(async ({ path }) => path.startsWith("/v2.0/subnetpools?") ? { subnetpools: [] } : { subnetpool: pool });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("requires admin access, the active project, and the default pool extension before reading", async () => {
    session("member");
    await expect(changeSubnetPoolDefault(scope, pool.id, change)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    session();
    await expect(getSubnetPoolDefaultCheck({ ...scope, projectId: foreign }, pool.id)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["subnet_allocation"] });
    await expect(getSubnetPoolDefaultCheck(scope, pool.id)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not allow a scoped admin to change a foreign pool or guess an unreported flag", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, project_id: foreign } });
    await expect(changeSubnetPoolDefault(scope, pool.id, change)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, is_default: undefined } });
    await expect(getSubnetPoolDefaultCheck(scope, pool.id)).resolves.toMatchObject({ ok: false, error: { code: "service-error" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("blocks promotion when a family default exists in another project and withholds its details", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool }).mockResolvedValueOnce({ subnetpools: [{ ...current, project_id: foreign }] });
    await expect(getSubnetPoolDefaultCheck(scope, pool.id)).resolves.toMatchObject({ ok: true, data: { blocker: { ownedPool: null } } });
    const { searchParams } = new URL(mocks.openstackRequest.mock.calls[1][0].path, "https://neutron.invalid");
    expect(searchParams.get("ip_version")).toBe("4");
    expect(searchParams.get("is_default")).toBe("true");
    expect(searchParams.has("project_id")).toBe(false);
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool }).mockResolvedValueOnce({ subnetpools: [{ ...current, project_id: foreign }] });
    await expect(changeSubnetPoolDefault(scope, pool.id, change)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("IPv4 default pool already exists") } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("follows pagination when identifying the current default owned by the active project", async () => {
    const marker = "52ecd461-4713-40ae-aab3-b7238453c065";
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: pool })
      .mockResolvedValueOnce({ subnetpools: [{ ...current, id: marker, ip_version: 6 }], subnetpools_links: [{ rel: "next", href: `/v2.0/subnetpools?marker=${marker}` }] })
      .mockResolvedValueOnce({ subnetpools: [current] });
    await expect(getSubnetPoolDefaultCheck(scope, pool.id)).resolves.toMatchObject({ ok: true, data: { blocker: { ownedPool: { id: current.id, name: current.name } } } });
    expect(mocks.openstackRequest.mock.calls[2][0].path).toContain(`marker=${marker}`);
  });

  it("sets only the native default flag, uses the revision, and verifies the returned resource", async () => {
    await expect(changeSubnetPoolDefault(scope, pool.id, change)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2.0/subnetpools/${pool.id}`, method: "PUT", body: { subnetpool: { is_default: true } },
      headers: { "If-Match": '"revision_number=4"' },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ subnetpool: { ...pool, is_default: true } })).toMatchObject({ is_default: true });
    expect(() => transform({ subnetpool: { ...pool, is_default: false } })).toThrow();
  });

  it("clears the current default without touching another pool or querying global defaults", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ subnetpool: { ...pool, is_default: true } });
    await expect(changeSubnetPoolDefault(scope, pool.id, { ...change, isDefault: false })).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: { subnetpool: { is_default: false } } }));
  });

  it("rejects stale input and preserves native conflicts", async () => {
    await expect(changeSubnetPoolDefault(scope, pool.id, { ...change, revision: 3 })).resolves.toMatchObject({ ok: false, error: { status: 412 } });
    await expect(changeSubnetPoolDefault(scope, pool.id, { ...change, confirmation: "Wrong" })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "conflict" } });
    await expect(changeSubnetPoolDefault(scope, pool.id, change)).resolves.toMatchObject({ ok: false, error: { status: 409 } });
  });
});
