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
}));

import { listPortSecurityGroupChoices } from "./neutron-port-security-group-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const owner = "22222222333344448555666666666666";
const unrelated = "33333333444445558666777777777777";
const owned = { id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c", project_id: scope.projectId, name: "web" };
const shared = { id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a", tenant_id: owner, name: "web" };
const global = { id: "52ecd461-4713-40ae-aab3-b7238453c065", project_id: owner, name: "global" };
const other = { id: "e0b0ce55-3714-4e56-a29e-293124fa9fc5", project_id: unrelated, name: "other" };
const policy = {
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
