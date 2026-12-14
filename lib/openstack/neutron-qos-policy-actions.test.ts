import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  discoverNetworkCapabilities: vi.fn(),
  listQosPolicyChoices: vi.fn(),
  executeOpenStackMutation: vi.fn(),
  openstackRequest: vi.fn(),
  discoverQosRuleOptions: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.getServicePolicy }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.discoverNetworkCapabilities,
  NEUTRON_QOS_EXTENSION: "qos",
  NEUTRON_REVISION_IF_MATCH_EXTENSION: "revision-if-match",
}));
vi.mock("./neutron-policy-resource-choices", () => ({
  listQosPolicyChoices: mocks.listQosPolicyChoices,
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.executeOpenStackMutation }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.openstackRequest }));
vi.mock("./neutron-qos-rule-capabilities", () => ({
  discoverQosRuleOptions: mocks.discoverQosRuleOptions,
}));

import { changeQosPolicyRule, createQosPolicy, deleteQosPolicy, getProjectQosPolicy, updateQosPolicy } from "./neutron-qos-policy-actions";

const scope = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const foreignProjectId = "22222222333344448555666666666666";
const policy = {
  id: "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c",
  name: "test-qos",
  project_id: scope.projectId,
  shared: false,
  is_default: false,
  rules: [],
};
const ruleId = "8df65ec8-0a6e-46ff-9eb3-56330ef7422b";
const bandwidth = {
  type: "bandwidth_limit" as const, direction: "egress" as const, maxKbps: 10000, burstKbits: 0,
};

function useRole(name: string) {
  mocks.getSession.mockResolvedValue({
    ...scope,
    keystoneProjectToken: "project-token",
    keystoneProjectRoles: [{ id: "role", name }],
  });
}

describe("Neutron QoS policies", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useRole("admin");
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["qos"] });
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
    mocks.openstackRequest.mockResolvedValue({ policy });
    mocks.discoverQosRuleOptions.mockResolvedValue([
      { type: "bandwidth_limit", directions: ["egress"], sendDirection: false, rate: { min: 1, max: 10000 }, burst: { min: 0, max: 2000 } },
      { type: "dscp_marking", marks: [0, 46] },
    ]);
  });

  it("uses the active project and native private, non-default creation defaults", async () => {
    useRole("manager");
    await expect(createQosPolicy(scope, { name: " test-qos ", description: " Test " })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      path: "/v2.0/qos/policies",
      scope,
      body: { policy: { name: "test-qos", description: "Test" } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ policy })).toEqual(policy);
    expect(() => transform({ policy: { ...policy, project_id: foreignProjectId } })).toThrow();
    expect(() => transform({ policy: { ...policy, is_default: true } })).toThrow();
    expect(() => transform({ policy: { ...policy, shared: true } })).toThrow();
  });

  it("rejects foreign scopes, unauthorized roles, unsupported QoS, and injected attributes", async () => {
    await expect(createQosPolicy({ ...scope, projectId: foreignProjectId }, { name: policy.name })).resolves.toMatchObject({ ok: false });
    useRole("member");
    await expect(createQosPolicy(scope, { name: policy.name })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    useRole("admin");
    await expect(createQosPolicy(scope, { name: policy.name, shared: true } as never)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: [] });
    await expect(createQosPolicy(scope, { name: policy.name })).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("only fetches details for an exact resource visible to the active project", async () => {
    mocks.listQosPolicyChoices.mockResolvedValueOnce([]);
    await expect(getProjectQosPolicy(scope, policy.id)).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    const shared = { ...policy, project_id: foreignProjectId };
    mocks.listQosPolicyChoices.mockResolvedValueOnce([shared]);
    mocks.openstackRequest.mockResolvedValueOnce({ policy: shared });
    await expect(getProjectQosPolicy(scope, policy.id)).resolves.toEqual(shared);
    expect(mocks.listQosPolicyChoices).toHaveBeenLastCalledWith(scope, policy.id);
  });

  it("renames an owned policy without writing unchanged fields, rules, sharing, or the default flag", async () => {
    const current = { ...policy, is_default: true, shared: true, revision_number: 4 };
    mocks.openstackRequest.mockResolvedValueOnce({ policy: current });
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["qos", "revision-if-match"] });
    useRole("manager");
    await expect(updateQosPolicy(scope, policy.id, { changes: { name: " renamed " }, revision: 4 })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT", path: `/v2.0/qos/policies/${policy.id}`, scope,
      body: { policy: { name: "renamed" } },
      headers: { "If-Match": '"revision_number=4"' },
      invalidates: expect.arrayContaining(["/networking/qos-policies", `/networking/qos-policies/${policy.id}`]),
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ policy: current })).toEqual(current);
    expect(() => transform({ policy: { ...current, project_id: foreignProjectId } })).toThrow();
    expect(() => transform({ policy: { ...current, id: ruleId } })).toThrow();
  });

  it("can clear a description without renaming or forcing revision checks on older regions", async () => {
    await expect(updateQosPolicy(scope, policy.id, { changes: { description: " " } })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT", body: { policy: { description: "" } },
    }));
    expect(mocks.executeOpenStackMutation.mock.calls[0][0]).not.toHaveProperty("headers");
  });

  it("rejects stale metadata before writing, and does not retry failed native preconditions", async () => {
    mocks.openstackRequest.mockResolvedValue({ policy: { ...policy, revision_number: 4 } });
    mocks.discoverNetworkCapabilities.mockResolvedValue({ discoveryStatus: "available", extensions: ["qos", "revision-if-match"] });
    const changes = { name: "renamed" };
    await expect(updateQosPolicy(scope, policy.id, { changes, revision: 3 })).resolves.toMatchObject({
      ok: false, error: { code: "conflict" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 412, requestId: "req-conflict" } });
    await expect(updateQosPolicy(scope, policy.id, { changes, revision: 4 })).resolves.toMatchObject({
      ok: false, error: { status: 412, requestId: "req-conflict", message: expect.stringContaining("changed while") },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });

  it("does not write foreign or ambiguous resources or accept extra metadata attributes", async () => {
    const changes = { name: "renamed" };
    for (const foreign of [
      { ...policy, shared: true, project_id: foreignProjectId },
      { ...policy, tenant_id: foreignProjectId },
    ]) {
      mocks.openstackRequest.mockResolvedValueOnce({ policy: foreign });
      await expect(updateQosPolicy(scope, policy.id, { changes })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    }
    for (const invalid of [{}, { name: "   " }, { ...changes, shared: true }, { description: "a".repeat(256) }]) {
      await expect(updateQosPolicy(scope, policy.id, { changes: invalid })).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    await expect(updateQosPolicy({ ...scope, projectId: foreignProjectId }, policy.id, { changes })).resolves.toMatchObject({ ok: false });
    useRole("member");
    await expect(updateQosPolicy(scope, policy.id, { changes })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("denies deleting foreign or default policies and requires the current name", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, project_id: foreignProjectId } });
    await expect(deleteQosPolicy(scope, policy.id, policy.name)).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, is_default: true } });
    await expect(deleteQosPolicy(scope, policy.id, policy.name)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(deleteQosPolicy(scope, policy.id, "old-name")).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("lets Neutron enforce in-use dependencies without deleting any binding", async () => {
    mocks.executeOpenStackMutation.mockResolvedValueOnce({ ok: false, error: { status: 409, message: "Conflict", requestId: "req-dependency" } });
    await expect(deleteQosPolicy(scope, policy.id, policy.name)).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("resources still using it"), requestId: "req-dependency" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "DELETE", path: `/v2.0/qos/policies/${policy.id}`,
    }));
  });

  it("returns directly to the policy list after deletion succeeds", async () => {
    await expect(deleteQosPolicy(scope, policy.id, policy.name)).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "DELETE", path: `/v2.0/qos/policies/${policy.id}`,
      invalidates: ["/networking/qos-policies", "/networking/rbac-policies"],
    }));
  });

  it("creates a bandwidth limit with the native body without sending direction to a legacy API", async () => {
    await expect(changeQosPolicyRule(scope, policy.id, { kind: "create", rule: bandwidth })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST",
      path: `/v2.0/qos/policies/${policy.id}/bandwidth_limit_rules`,
      body: { bandwidth_limit_rule: { max_kbps: 10000, max_burst_kbps: 0 } },
      invalidates: [`/networking/qos-policies/${policy.id}`],
    }));
  });

  it("updates the existing DSCP rule by ID and preserves zero as a valid value", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, rules: [{ id: ruleId, type: "dscp_marking", dscp_mark: 46 }] } });
    await expect(changeQosPolicyRule(scope, policy.id, {
      kind: "update", ruleId, rule: { type: "dscp_marking", dscpMark: 0 },
    })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PUT", path: `/v2.0/qos/policies/${policy.id}/dscp_marking_rules/${ruleId}`,
      body: { dscp_marking_rule: { dscp_mark: 0 } },
    }));
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ dscp_marking_rule: { id: ruleId, dscp_mark: 0 } })).toBeNull();
    expect(() => transform({ dscp_marking_rule: { id: policy.id, dscp_mark: 0 } })).toThrow();
  });

  it("adds, edits, and deletes minimum-bandwidth rules using the native policy subresource", async () => {
    const rule = { type: "minimum_bandwidth", direction: "ingress", minKbps: 0 } as const;
    const saved = { id: ruleId, type: rule.type, direction: rule.direction, min_kbps: 0 };
    const collection = `/v2.0/qos/policies/${policy.id}/minimum_bandwidth_rules`;
    mocks.discoverQosRuleOptions.mockResolvedValue([
      { type: rule.type, directions: ["egress", "ingress"], rate: { min: 0, max: 50000 } },
    ]);
    expect(await changeQosPolicyRule(scope, policy.id, { kind: "create", rule })).toMatchObject({ ok: true });
    mocks.openstackRequest.mockResolvedValue({ policy: { ...policy, rules: [saved] } });
    expect(await changeQosPolicyRule(scope, policy.id, { kind: "update", ruleId, rule: { ...rule, minKbps: 2500 } }))
      .toMatchObject({ ok: true });
    expect(await changeQosPolicyRule(scope, policy.id, { kind: "delete", ruleId, ruleType: rule.type })).toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "POST", path: collection, body: { minimum_bandwidth_rule: { direction: "ingress", min_kbps: 0 } },
    }));
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "PUT", path: `${collection}/${ruleId}`, body: { minimum_bandwidth_rule: { direction: "ingress", min_kbps: 2500 } },
    }));
    expect(mocks.executeOpenStackMutation).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "DELETE", path: `${collection}/${ruleId}`,
    }));
  });

  it("rejects minimum-bandwidth values outside the driver range or directions and hides unavailable types", async () => {
    const rule = { type: "minimum_bandwidth", direction: "egress", minKbps: 2000 } as const;
    await expect(changeQosPolicyRule(scope, policy.id, { kind: "create", rule })).resolves.toMatchObject({
      ok: false, error: { message: expect.stringContaining("not available") },
    });
    mocks.discoverQosRuleOptions.mockResolvedValue([
      { type: rule.type, directions: ["egress"], rate: { min: 10, max: 50000 } },
    ]);
    for (const input of [{ ...rule, minKbps: 9 }, { ...rule, minKbps: 50001 }, { ...rule, direction: "ingress" as const }]) {
      await expect(changeQosPolicyRule(scope, policy.id, { kind: "create", rule: input })).resolves.toMatchObject({
        ok: false, error: { message: expect.stringContaining("not supported") },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("deletes a matching rule even when the type is no longer available for creation", async () => {
    mocks.discoverQosRuleOptions.mockResolvedValue([]);
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, rules: [{ id: ruleId, type: "bandwidth_limit" }] } });
    await expect(changeQosPolicyRule(scope, policy.id, {
      kind: "delete", ruleId, ruleType: "bandwidth_limit",
    })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "DELETE", path: `/v2.0/qos/policies/${policy.id}/bandwidth_limit_rules/${ruleId}`,
    }));
    expect(mocks.discoverQosRuleOptions).not.toHaveBeenCalled();
  });

  it("rejects foreign ownership, mismatched rule types, and unknown IDs without writing", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, project_id: foreignProjectId } });
    await expect(changeQosPolicyRule(scope, policy.id, { kind: "create", rule: bandwidth })).resolves.toMatchObject({ ok: false, error: { status: 403 } });
    mocks.openstackRequest.mockResolvedValueOnce({ policy: { ...policy, rules: [{ id: ruleId, type: "dscp_marking" }] } });
    await expect(changeQosPolicyRule(scope, policy.id, { kind: "update", ruleId, rule: bandwidth })).resolves.toMatchObject({ ok: false });
    await expect(changeQosPolicyRule(scope, policy.id, { kind: "delete", ruleId, ruleType: "bandwidth_limit" })).resolves.toMatchObject({ ok: false });
    expect(mocks.discoverQosRuleOptions).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects values no longer supported by the active region", async () => {
    for (const rule of [
      { ...bandwidth, direction: "ingress" as const },
      { ...bandwidth, maxKbps: 10001 },
      { type: "dscp_marking" as const, dscpMark: 8 },
    ]) {
      await expect(changeQosPolicyRule(scope, policy.id, { kind: "create", rule })).resolves.toMatchObject({
        ok: false, error: { message: expect.stringContaining("not supported") },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
