import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  discoverNetworkCapabilities: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
  executeOpenStackMutation: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_ADDRESS_GROUP_EXTENSION: "address-group",
  NEUTRON_RBAC_ADDRESS_GROUP_EXTENSION: "rbac-address-group",
  NEUTRON_ADDRESS_SCOPE_EXTENSION: "address-scope",
  NEUTRON_RBAC_ADDRESS_SCOPE_EXTENSION: "rbac-address-scope",
  NEUTRON_SUBNET_ALLOCATION_EXTENSION: "subnet_allocation",
  NEUTRON_RBAC_SUBNET_POOL_EXTENSION: "rbac-subnetpool",
  NEUTRON_RBAC_POLICIES_EXTENSION: "rbac-policies",
  NEUTRON_RBAC_SECURITY_GROUPS_EXTENSION: "rbac-security-groups",
  NEUTRON_SECURITY_GROUP_EXTENSION: "security-group",
  NEUTRON_QOS_EXTENSION: "qos",
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));

import { changeAddressGroupProjectShare, changeNeutronProjectShare, changeNetworkProjectShare, changeSecurityGroupProjectShare, listNeutronResourceProjectShares, listNetworkProjectShares, listOwnedNeutronGrantChoices, listOwnedNetworkGrantChoices, listSubnetPoolScopeChangeShares } from "./neutron-rbac-sharing-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const target = "22222222333344448555666666666666";
const otherProject = "33333333444445558666777777777777";
const networkId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c";
const otherNetworkId = "09f8cb85-4fc7-4199-ac2f-d5ec3197738a";
const policyId = "52ecd461-4713-40ae-aab3-b7238453c065";
const wildcardId = "e0b0ce55-3714-4e56-a29e-293124fa9fc5";
const network = { network: { id: networkId, project_id: scope.projectId } };
const policy = {
  id: policyId,
  object_id: networkId,
  object_type: "network",
  action: "access_as_shared",
  project_id: scope.projectId,
  target_tenant: target,
};
const grant = { kind: "grant", targetProjectId: target } as const;
const revoke = { kind: "revoke", targetProjectId: target, policyId } as const;
const retarget = { kind: "retarget", targetProjectId: target, newTargetProjectId: otherProject, policyId } as const;
const gatewayNetwork = { network: { ...network.network, "router:external": false } };
const gatewayPolicy = { ...policy, action: "access_as_external" };

function useAdminScope(projectId = scope.projectId) {
  mocks.getSession.mockResolvedValue({
    ...scope,
    projectId,
    keystoneProjectToken: "project-token",
    keystoneProjectRoles: [{ id: "admin-role", name: "admin" }],
  });
}

describe("Subnet pool scope change sharing checks", () => {
  const pool = { subnetpool: { id: networkId, project_id: scope.projectId } };
  const poolPolicy = { ...policy, object_type: "subnetpool" };

  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["rbac-policies", "rbac-subnetpool"] });
  });

  it("uses the generic catalog when only network RBAC is advertised", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["rbac-policies"] });
    mocks.openstackRequest.mockResolvedValueOnce(pool).mockResolvedValueOnce({ rbac_policies: [policy, { ...poolPolicy, object_id: otherNetworkId }] });
    await expect(listSubnetPoolScopeChangeShares(scope, networkId)).resolves.toEqual({ shares: [], sharedWithAll: false });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `/v2.0/rbac-policies?project_id=${scope.projectId}&object_id=${networkId}&action=access_as_shared`,
    }));
  });

  it("still finds targeted and wildcard pool grants if the subtype alias is omitted", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["rbac-policies"] });
    mocks.openstackRequest.mockResolvedValueOnce(pool).mockResolvedValueOnce({ rbac_policies: [poolPolicy, { ...poolPolicy, id: wildcardId, target_tenant: "*" }] });
    await expect(listSubnetPoolScopeChangeShares(scope, networkId)).resolves.toEqual({ shares: [{ id: policyId, targetProjectId: target }], sharedWithAll: true });
  });

  it("does not treat an unreadable catalog as no grants when subtype support is advertised", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(pool).mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(listSubnetPoolScopeChangeShares(scope, networkId)).rejects.toMatchObject({ status: 403 });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({ path: expect.stringContaining("object_type=subnetpool") }));
  });

  it("skips requests only when RBAC is absent, not when discovery is unavailable", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: [] })
      .mockResolvedValueOnce({ discoveryStatus: "unavailable" });
    await expect(listSubnetPoolScopeChangeShares(scope, networkId)).resolves.toEqual({ shares: [], sharedWithAll: false });
    await expect(listSubnetPoolScopeChangeShares(scope, networkId)).rejects.toThrow("Could not verify Neutron RBAC support.");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });
});

describe.each([
  { resource: "address_scope", path: "/v2.0/address-scopes", key: "address_scopes", detail: "address_scope", dependencies: "subnet pools", extensions: ["address-scope", "rbac-address-scope"] },
  { resource: "subnetpool", path: "/v2.0/subnetpools", key: "subnetpools", detail: "subnetpool", dependencies: "subnets allocated", extensions: ["subnet_allocation", "rbac-subnetpool"] },
] as const)("Neutron $resource sharing", ({ resource, path, key, detail, dependencies, extensions }) => {
  const owned = { id: networkId, project_id: scope.projectId, name: "test-resource" };
  const selectedPolicy = { ...policy, object_type: resource };

  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["rbac-policies", ...extensions] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("lists only owned resources even when scoped admin reads include foreign ones", async () => {
    mocks.openstackRequest.mockResolvedValue({
      [key]: [owned, { ...owned, id: otherNetworkId, tenant_id: otherProject }],
    });
    await expect(listOwnedNeutronGrantChoices(scope, resource)).resolves.toMatchObject([{ id: networkId, name: owned.name }]);
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: expect.stringContaining(`${path}?project_id=${scope.projectId}`),
    }));
  });

  it("grants targeted access using the exact native resource", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ [detail]: owned }).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", resource)).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: `${path}/${networkId}` }));
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST", path: "/v2.0/rbac-policies",
      body: { rbac_policy: { action: "access_as_shared", object_type: resource, object_id: networkId, target_tenant: target } },
    }));
  });

  it("retargets only the native policy and preserves a dependency failure on revoke", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ [detail]: owned })
      .mockResolvedValueOnce({ rbac_policies: [selectedPolicy] })
      .mockResolvedValueOnce({ rbac_policy: selectedPolicy });
    await expect(changeNeutronProjectShare(scope, networkId, retarget, "shared", resource)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "PUT", path: `/v2.0/rbac-policies/${policyId}`, body: { rbac_policy: { target_tenant: otherProject } },
    }));

    mocks.openstackRequest.mockResolvedValueOnce({ [detail]: owned }).mockResolvedValueOnce({ rbac_policy: selectedPolicy });
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 409, message: "Conflict", requestId: "req-dependency" } });
    await expect(changeNeutronProjectShare(scope, networkId, revoke, "shared", resource)).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining(dependencies), requestId: "req-dependency" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(expect.objectContaining({ method: "DELETE", path: `/v2.0/rbac-policies/${policyId}` }));
  });

  it("rejects foreign owners, wrong resources and unrelated actions without writing", async () => {
    await expect(changeNeutronProjectShare(scope, networkId, grant, "gateway", resource)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({ [detail]: { ...owned, tenant_id: otherProject } });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", resource)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.openstackRequest.mockResolvedValueOnce({ [detail]: owned }).mockResolvedValueOnce({ rbac_policy: { ...selectedPolicy, object_id: otherNetworkId } });
    await expect(changeNeutronProjectShare(scope, networkId, revoke, "shared", resource)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});

describe("Neutron subnet pool RBAC capability fallback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["rbac-policies", "subnet_allocation"] });
  });

  it("probes the typed collection for older OVN without making a write", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [] }).mockResolvedValueOnce({ subnetpools: [] });
    await expect(listOwnedNeutronGrantChoices(scope, "subnetpool")).resolves.toEqual([]);
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: `/v2.0/rbac-policies?project_id=${scope.projectId}&object_type=subnetpool&fields=object_type`,
    }));
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("fails closed when the probe fails or returns the wrong type", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(400, "Unknown resource type"));
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", "subnetpool")).resolves.toMatchObject({ ok: false, error: { status: 404 } });
    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [{ object_type: "network" }] });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", "subnetpool")).resolves.toMatchObject({ ok: false, error: { status: 404 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects unsupported resource names before capability discovery or Neutron requests", async () => {
    const invalidResource = "unsupported-resource" as never;
    await expect(listOwnedNeutronGrantChoices(scope, invalidResource)).rejects.toThrow("Invalid Neutron grant resource.");
    await expect(listNeutronResourceProjectShares(scope, networkId, invalidResource)).rejects.toThrow("Invalid Neutron grant resource.");
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", invalidResource)).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mocks.discoverNetworkCapabilities).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});

describe("Neutron QoS policy sharing", () => {
  const qos = { id: networkId, project_id: scope.projectId, name: "test-qos" };
  const qosGrant = { ...policy, object_type: "qos_policy" };

  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["qos", "rbac-policies"],
    });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("only lists verified owned QoS policies for grant creation", async () => {
    mocks.openstackRequest.mockResolvedValue({
      policies: [qos, { id: otherNetworkId, project_id: otherProject }],
    });
    await expect(listOwnedNeutronGrantChoices(scope, "qos_policy")).resolves.toMatchObject([{ id: networkId, name: "test-qos" }]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: expect.stringContaining(`/v2.0/qos/policies?project_id=${scope.projectId}`),
    }));
  });

  it("writes native targeted shared access without changing QoS policy attributes", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ policy: qos }).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", "qos_policy")).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      path: "/v2.0/rbac-policies",
      body: { rbac_policy: { action: "access_as_shared", object_type: "qos_policy", object_id: networkId, target_tenant: target } },
    }));
    expect(mocks.executeOpenStackMutation.mock.calls[0][0].transform({ rbac_policy: qosGrant })).toBeNull();
  });

  it("rejects foreign QoS owners and non-shared access", async () => {
    mocks.openstackRequest.mockResolvedValue({ policy: { ...qos, tenant_id: otherProject } });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "gateway", "qos_policy")).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", "qos_policy")).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("requires both QoS and RBAC capabilities", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["qos"] });
    await expect(changeNeutronProjectShare(scope, networkId, grant, "shared", "qos_policy")).resolves.toMatchObject({ ok: false, error: { status: 404 } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("keeps a native policy in use and preserves the dependency conflict", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ policy: qos }).mockResolvedValueOnce({ rbac_policy: qosGrant });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: false, error: { status: 409, message: "Conflict", requestId: "req-qos" } });
    await expect(changeNeutronProjectShare(scope, networkId, revoke, "shared", "qos_policy")).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("ports or networks"), requestId: "req-qos" },
    });
  });
});

describe("Neutron security group sharing", () => {
  const group = { security_group: { id: networkId, project_id: scope.projectId } };
  const groupPolicy = { ...policy, object_type: "security_group" };

  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({
      discoveryStatus: "available", extensions: ["security-group", "rbac-security-groups", "rbac-policies"],
    });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("creates native shared access for a verified owner", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(group).mockResolvedValueOnce({ rbac_policies: [policy] });
    await expect(changeSecurityGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      body: { rbac_policy: { action: "access_as_shared", object_type: "security_group", object_id: networkId, target_tenant: target } },
    }));
    expect(mocks.executeOpenStackMutation.mock.calls[0][0].transform({ rbac_policy: groupPolicy })).toBeNull();
  });

  it("finds an existing grant on a later page before writing", async () => {
    const first = { ...groupPolicy, id: wildcardId, target_tenant: "*" };
    mocks.openstackRequest.mockResolvedValueOnce(group).mockResolvedValueOnce({
      rbac_policies: [first],
      rbac_policies_links: [{
        rel: "next",
        href: `/v2.0/rbac-policies?marker=${first.id}`,
      }],
    }).mockResolvedValueOnce({ rbac_policies: [groupPolicy] });

    await expect(changeSecurityGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({
      ok: false, error: { message: "This security group is already shared with that project." },
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `/v2.0/rbac-policies?project_id=${scope.projectId}&object_type=security_group&object_id=${networkId}&action=access_as_shared&marker=${first.id}`,
    }));
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not grant access to groups owned by another project", async () => {
    mocks.openstackRequest.mockResolvedValue({ security_group: { id: networkId, tenant_id: otherProject } });
    await expect(changeSecurityGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not probe or write for an unavailable extension", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["security-group", "rbac-policies"] });
    await expect(changeSecurityGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: false, error: { status: 404 } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("retargets an existing grant without replacing it", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(group)
      .mockResolvedValueOnce({ rbac_policies: [] }).mockResolvedValueOnce({ rbac_policy: groupPolicy });
    await expect(changeSecurityGroupProjectShare(scope, networkId, retarget)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT", path: `/v2.0/rbac-policies/${policyId}`, body: { rbac_policy: { target_tenant: otherProject } },
    }));
  });

  it("preserves Neutron's dependency conflict and identifies ports", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(group).mockResolvedValueOnce({ rbac_policy: groupPolicy });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: false, error: { status: 409, message: "Conflict", requestId: "req-sg" } });
    await expect(changeSecurityGroupProjectShare(scope, networkId, revoke)).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("ports using this security group"), requestId: "req-sg" },
    });
  });
});

describe("Neutron targeted network sharing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({ ...scope, keystoneProjectToken: "project-token" });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("only lists the active owner's network grants and reports the wildcard separately", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({
      rbac_policies: [
        policy,
        { ...policy, id: wildcardId, target_tenant: "*", target_project: "*" },
        { ...policy, object_id: otherNetworkId },
        { ...policy, project_id: otherProject },
        { ...policy, action: "access_as_external" },
        { ...policy, object_type: "security_group" },
      ],
    });
    await expect(listNetworkProjectShares(scope, networkId)).resolves.toEqual({
      shares: [{ id: policyId, targetProjectId: target }],
      sharedWithAll: true,
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `/v2.0/rbac-policies?project_id=${scope.projectId}&object_type=network&object_id=${networkId}&action=access_as_shared`,
      errorMode: "throw",
    }));
  });

  it("separates policy permission errors from an empty list", async () => {
    const error = new OpenStackRequestError(403, "Permission denied");
    mocks.openstackRequest.mockResolvedValueOnce(network).mockRejectedValueOnce(error);
    await expect(listNetworkProjectShares(scope, networkId)).rejects.toBe(error);
  });

  it("does not fetch policies or change access on an admin-visible network not owned by the active project", async () => {
    mocks.openstackRequest.mockResolvedValue({
      network: { id: networkId, project_id: otherProject },
    });
    await expect(listNetworkProjectShares(scope, networkId)).rejects.toMatchObject({ status: 403 });
    await expect(changeNetworkProjectShare(scope, networkId, grant)).resolves.toMatchObject({
      ok: false, error: { code: "permission-denied" },
    });
    expect(mocks.openstackRequest.mock.calls.map(([request]) => request.path)).toEqual([
      `/v2.0/networks/${networkId}`,
      `/v2.0/networks/${networkId}`,
    ]);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("grants access only through a targeted shared-network policy", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeNetworkProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(expect.objectContaining({
      scope,
      method: "POST",
      path: "/v2.0/rbac-policies",
      body: { rbac_policy: {
        object_type: "network",
        object_id: networkId,
        action: "access_as_shared",
        target_tenant: target,
      } },
    }));
  });

  it("normalizes a dashed project ID for grant creation and verifies the returned policy matches", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeNetworkProjectShare(scope, networkId, { ...grant, targetProjectId: "22222222-3333-4444-8555-666666666666" })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: { rbac_policy: { action: "access_as_shared", object_type: "network", object_id: networkId, target_tenant: target } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ rbac_policy: policy })).toBeNull();
    expect(() => transform({ rbac_policy: { ...policy, target_tenant: otherProject } })).toThrow("Unexpected Neutron RBAC create response");
    expect(() => transform({ rbac_policy: gatewayPolicy })).toThrow("Unexpected Neutron RBAC create response");
  });

  it("lists only validated owned networks, including legacy owner fields, across catalog pages", async () => {
    const foreign = { id: otherNetworkId, name: "Foreign network", project_id: otherProject, "router:external": true };
    const owned = { ...network.network, name: " Owned ", "router:external": false };
    const legacy = { id: policyId, name: "Legacy", tenant_id: scope.projectId, "router:external": null };
    mocks.openstackRequest.mockResolvedValueOnce({
      networks: [owned, foreign],
      networks_links: [{ rel: "next", href: `https://alternate.invalid/network/v2.0/networks?marker=${otherNetworkId}&project_id=${otherProject}` }],
    }).mockResolvedValueOnce({ networks: [legacy, owned, { ...foreign, project_id: scope.projectId, tenant_id: otherProject }] });
    await expect(listOwnedNetworkGrantChoices(scope)).resolves.toEqual([
      { id: policyId, name: "Legacy", project_id: scope.projectId, "router:external": undefined },
      { id: networkId, name: "Owned", project_id: scope.projectId, "router:external": false },
    ]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `/v2.0/networks?project_id=${scope.projectId}&limit=100&sort_key=id&sort_dir=asc&marker=${otherNetworkId}`,
      errorMode: "throw",
    }));
  });

  it("reports an unavailable or repeated catalog rather than presenting it as empty", async () => {
    const page = { networks: [network.network], networks_links: [{ rel: "next", href: `/v2.0/networks?marker=${networkId}` }] };
    mocks.openstackRequest.mockResolvedValueOnce(page).mockResolvedValueOnce(page);
    await expect(listOwnedNetworkGrantChoices(scope)).rejects.toThrow("Repeated Neutron grant catalog marker");
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(listOwnedNetworkGrantChoices(scope)).rejects.toMatchObject({ status: 403 });
    await expect(listOwnedNetworkGrantChoices({ ...scope, projectId: otherProject })).rejects.toThrow();
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(3);
  });

  it.each(["*", "not-a-project-id", scope.projectId])("never grants an invalid or self target: %s", async (targetProjectId) => {
    await expect(changeNetworkProjectShare(scope, networkId, { ...grant, targetProjectId })).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not create duplicate grants or trust a stale project scope", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({
      rbac_policies: [{ ...policy, target_tenant: undefined, target_project: target }],
    });
    await expect(changeNetworkProjectShare(scope, networkId, grant)).resolves.toMatchObject({
      ok: false, error: { message: "This network is already shared with that project." },
    });
    await expect(changeNetworkProjectShare({ ...scope, projectId: otherProject }, networkId, grant)).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    { object_id: otherNetworkId },
    { target_tenant: "*" },
    { target_tenant: otherProject },
    { action: "access_as_external" },
    { project_id: otherProject },
  ])("does not delete a grant that differs from the intended owner, target or action: %o", async (patch) => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({
      rbac_policy: { ...policy, ...patch },
    });
    await expect(changeNetworkProjectShare(scope, networkId, revoke)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("revokes only the matching policy and surfaces a dependency conflict without deleting ports", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network).mockResolvedValueOnce({ rbac_policy: policy });
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: false, error: { code: "conflict", status: 409, message: "Conflict", requestId: "req-example" },
    });
    await expect(changeNetworkProjectShare(scope, networkId, revoke)).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("still has ports"), requestId: "req-example" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope,
      method: "DELETE",
      path: `/v2.0/rbac-policies/${policyId}`,
    }));
  });

  it("changes only the target of an existing network grant, retaining the policy ID", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network)
      .mockResolvedValueOnce({ rbac_policies: [policy] })
      .mockResolvedValueOnce({ rbac_policy: policy });
    const change = { ...retarget, newTargetProjectId: "33333333-4444-4555-8666-777777777777" };
    await expect(changeNetworkProjectShare(scope, networkId, change)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope,
      method: "PUT",
      path: `/v2.0/rbac-policies/${policyId}`,
      body: { rbac_policy: { target_tenant: otherProject } },
      invalidates: expect.arrayContaining(["/networking/rbac-policies", "/networking/networks/shared"]),
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ rbac_policy: { ...policy, target_tenant: otherProject } })).toBeNull();
    expect(() => transform({ rbac_policy: policy })).toThrow("Unexpected Neutron RBAC update response");
  });

  it.each(["*", target, scope.projectId, "not-a-project-id"])("does not retarget to a wildcard, unchanged, self or invalid ID: %s", async (newTargetProjectId) => {
    await expect(changeNetworkProjectShare(scope, networkId, { ...retarget, newTargetProjectId })).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects replacing a target that already has the same access type", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(network)
      .mockResolvedValueOnce({ rbac_policies: [{ ...policy, target_tenant: otherProject }] });
    await expect(changeNetworkProjectShare(scope, networkId, retarget)).resolves.toMatchObject({
      ok: false, error: { message: "This network is already shared with that project." },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    { target_tenant: "*" },
    { target_tenant: otherProject },
    { action: "access_as_external" },
    { object_type: "security_group" },
    { project_id: otherProject },
  ])("does not retarget a stale or mismatched policy: %o", async (patch) => {
    mocks.openstackRequest.mockResolvedValueOnce(network)
      .mockResolvedValueOnce({ rbac_policies: [policy] })
      .mockResolvedValueOnce({ rbac_policy: { ...policy, ...patch } });
    await expect(changeNetworkProjectShare(scope, networkId, retarget)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("reads gateway grants separately from ordinary network sharing, including wildcard context", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(gatewayNetwork).mockResolvedValueOnce({
      rbac_policies: [
        policy,
        gatewayPolicy,
        { ...gatewayPolicy, id: wildcardId, target_tenant: "*" },
      ],
    });
    await expect(listNetworkProjectShares(scope, networkId, "gateway")).resolves.toEqual({
      shares: [{ id: policyId, targetProjectId: target }],
      sharedWithAll: true,
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      path: expect.stringContaining("&action=access_as_external"),
    }));
  });

  it("uses only a targeted native grant when the owning admin enables gateway access", async () => {
    useAdminScope();
    mocks.openstackRequest.mockResolvedValueOnce(gatewayNetwork).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeNetworkProjectShare(scope, networkId, grant, "gateway")).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      path: "/v2.0/rbac-policies",
      body: { rbac_policy: {
        object_type: "network",
        object_id: networkId,
        action: "access_as_external",
        target_tenant: target,
      } },
    }));
  });

  it("does not grant, retarget, or revoke gateway access without the admin role in the active scope", async () => {
    for (const command of [grant, revoke, retarget]) {
      await expect(changeNetworkProjectShare(scope, networkId, command, "gateway")).resolves.toMatchObject({
        ok: false, error: { code: "permission-denied" },
      });
    }
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("retargets only the gateway policy and lets Neutron block it when a router depends on the grant", async () => {
    useAdminScope();
    mocks.openstackRequest.mockResolvedValueOnce(gatewayNetwork)
      .mockResolvedValueOnce({ rbac_policies: [gatewayPolicy] })
      .mockResolvedValueOnce({ rbac_policy: gatewayPolicy });
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: false, error: { code: "conflict", status: 409, message: "Conflict", requestId: "req-router" },
    });
    await expect(changeNetworkProjectShare(scope, networkId, retarget, "gateway")).resolves.toMatchObject({
      ok: false, error: { message: expect.stringMatching(/blocked the target change.*router gateways/), requestId: "req-router" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT",
      path: `/v2.0/rbac-policies/${policyId}`,
      body: { rbac_policy: { target_tenant: otherProject } },
    }));
  });

  it("rejects gateway writes for another project's network even as an admin", async () => {
    useAdminScope();
    mocks.openstackRequest.mockResolvedValue({
      network: { id: networkId, project_id: otherProject, "router:external": true },
    });
    await expect(changeNetworkProjectShare(scope, networkId, grant, "gateway")).resolves.toMatchObject({
      ok: false, error: { code: "permission-denied" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects an unsupported gateway grant when Neutron does not expose external network state", async () => {
    useAdminScope();
    mocks.openstackRequest.mockResolvedValueOnce(network);
    await expect(changeNetworkProjectShare(scope, networkId, grant, "gateway")).resolves.toMatchObject({ ok: false });
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([policy, { ...gatewayPolicy, target_tenant: "*" }])(
    "does not revoke ordinary sharing or wildcard access from the gateway panel",
    async (rbac_policy) => {
      useAdminScope();
      mocks.openstackRequest.mockResolvedValueOnce(gatewayNetwork).mockResolvedValueOnce({ rbac_policy });
      await expect(changeNetworkProjectShare(scope, networkId, revoke, "gateway")).resolves.toMatchObject({ ok: false });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("keeps the native gateway dependency conflict separate from ordinary port dependencies", async () => {
    useAdminScope();
    mocks.openstackRequest.mockResolvedValueOnce(gatewayNetwork).mockResolvedValueOnce({ rbac_policy: gatewayPolicy });
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: false, error: { code: "conflict", status: 409, message: "Conflict", requestId: "req-router" },
    });
    await expect(changeNetworkProjectShare(scope, networkId, revoke, "gateway")).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("router gateways"), requestId: "req-router" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "DELETE",
      path: `/v2.0/rbac-policies/${policyId}`,
    }));
  });
});

describe("Neutron address group sharing", () => {
  const group = { address_group: { id: networkId, project_id: scope.projectId } };
  const groupPolicy = { ...policy, object_type: "address_group" };

  beforeEach(() => {
    vi.resetAllMocks();
    useAdminScope();
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["address-group", "rbac-address-group", "rbac-policies"] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("lists only owned address groups and filters grants for the exact resource and shared action", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ address_groups: [{ ...group.address_group, name: "Owned" }, { id: otherNetworkId, project_id: otherProject }] })
      .mockResolvedValueOnce(group)
      .mockResolvedValueOnce({ rbac_policies: [groupPolicy, policy, { ...groupPolicy, action: "access_as_external" }] });
    await expect(listOwnedNeutronGrantChoices(scope, "address_group")).resolves.toMatchObject([{ id: networkId, name: "Owned" }]);
    await expect(listNeutronResourceProjectShares(scope, networkId, "address_group")).resolves.toEqual({ shares: [{ id: policyId, targetProjectId: target }], sharedWithAll: false });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(expect.objectContaining({ path: expect.stringContaining("&object_type=address_group&") }));
  });

  it("writes a targeted address group grant with no network or gateway attributes", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(group).mockResolvedValueOnce({ rbac_policies: [policy] });
    await expect(changeAddressGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: true });
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      body: { rbac_policy: { action: "access_as_shared", object_type: "address_group", object_id: networkId, target_tenant: target } },
    }));
    expect(transform({ rbac_policy: groupPolicy })).toBeNull();
    expect(() => transform({ rbac_policy: policy })).toThrow();
  });

  it.each([revoke, retarget])("keeps native dependency checks for $kind", async (command) => {
    mocks.openstackRequest.mockResolvedValueOnce(group);
    if (command.kind === "retarget") mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [] });
    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policy: groupPolicy });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: false, error: { code: "conflict", status: 409, message: "Conflict" } });
    await expect(changeAddressGroupProjectShare(scope, networkId, command)).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("security group rules using this address group") },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: command.kind === "retarget" ? "PUT" : "DELETE",
      path: `/v2.0/rbac-policies/${policyId}`,
    }));
  });

  it("rejects unsupported, foreign, and wildcard grants before a write", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValueOnce({ discoveryStatus: "available", extensions: ["address-group"] });
    await expect(changeAddressGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: false });
    mocks.openstackRequest.mockResolvedValueOnce({ address_group: { ...group.address_group, project_id: otherProject } });
    await expect(changeAddressGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: false, error: { code: "permission-denied" } });
    mocks.openstackRequest.mockResolvedValueOnce(group).mockResolvedValueOnce({ rbac_policy: { ...groupPolicy, target_tenant: "*" } });
    await expect(changeAddressGroupProjectShare(scope, networkId, revoke)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("works on ML2/OVN without the dedicated alias only when the scoped typed read succeeds", async () => {
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["address-group", "rbac-policies"] });
    const probe = `/v2.0/rbac-policies?project_id=${scope.projectId}&object_type=address_group&fields=object_type`;
    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [{ object_type: "network" }] });
    await expect(changeAddressGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: false });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: probe }));
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();

    mocks.openstackRequest.mockResolvedValueOnce({ rbac_policies: [] })
      .mockResolvedValueOnce(group).mockResolvedValueOnce({ rbac_policies: [] });
    await expect(changeAddressGroupProjectShare(scope, networkId, grant)).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: probe }));
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledOnce();
  });
});
