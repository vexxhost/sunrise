import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getOctaviaComponentStatus } from "./octavia-component-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const loadBalancerId = "1901c75e-44ee-4e88-9763-99116fec51e8";
const otherId = "99d00d5c-59d1-4efa-bb61-3941f75d260b";
const poolId = "22222222-2222-4222-8222-222222222222";
const listenerId = "33333333-3333-4333-8333-333333333333";
const policyId = "44444444-4444-4444-8444-444444444444";

describe.each([
  ["octavia-listener-delete", "listener", "listeners"],
  ["octavia-pool-delete", "pool", "pools"],
] as const)("%s readback", (kind, resource, collection) => {
  const component = { id, project_id: scope.projectId, loadbalancers: [{ id: loadBalancerId }] };
  const parent = { id: loadBalancerId, project_id: scope.projectId, [collection]: [{ id: otherId }] };
  const missing = new OpenStackRequestError(404, "Not found");
  const status = () => getOctaviaComponentStatus(scope, { kind, id, loadBalancerId });

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["PENDING_DELETE", "pending"],
    ["ACTIVE", "pending"],
    ["ERROR", "failed"],
    ["DELETED", "succeeded"],
  ])("reports verified %s as %s", async (provisioning_status, expected) => {
    mock.read.mockResolvedValue({ [resource]: { ...component, provisioning_status } });
    await expect(status()).resolves.toMatchObject({ ok: true, data: expected, scope });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it("does not accept an unrelated child marked DELETED", async () => {
    mock.read.mockResolvedValue({
      [resource]: { ...component, loadbalancers: [{ id: otherId }], provisioning_status: "DELETED" },
    });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it("corroborates a missing child with the scoped parent's matching collection", async () => {
    mock.read.mockRejectedValueOnce(missing).mockResolvedValueOnce({ loadbalancer: parent });
    await expect(status()).resolves.toMatchObject({ ok: true, data: "succeeded", scope });
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/v2/lbaas/loadbalancers/${loadBalancerId}?fields=id&fields=project_id&fields=${collection}`,
    }));
  });

  it("keeps polling if the verified parent still references the child", async () => {
    mock.read.mockRejectedValueOnce(missing).mockResolvedValueOnce({
      loadbalancer: { ...parent, [collection]: [{ id }] },
    });
    await expect(status()).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([
    { id: otherId },
    { project_id: "another-project" },
    { [collection]: undefined },
    { [collection]: [{}] },
  ])("does not confirm deletion from invalid parent evidence (%j)", async (changes) => {
    mock.read.mockRejectedValueOnce(missing).mockResolvedValueOnce({ loadbalancer: { ...parent, ...changes } });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it("does not confuse a missing parent with a verified child removal", async () => {
    mock.read.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
  });

  it("does not fall back to the parent after a forbidden child read", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "permission-denied", retryable: false } });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ["octavia-listener-create", "listener"],
  ["octavia-pool-create", "pool"],
] as const)("%s readback", (kind, resource) => {
  const component = {
    id,
    project_id: "PROJECT-A",
    loadbalancers: [{ id: loadBalancerId }],
    provisioning_status: "ACTIVE",
    operating_status: "OFFLINE",
    tls_container_ref: "private-tls-reference",
  };
  const status = () => getOctaviaComponentStatus(scope, { kind, id: id.toUpperCase(), loadBalancerId });

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["PENDING_CREATE", "pending"],
    ["PENDING_UPDATE", "pending"],
    ["ACTIVE", "succeeded"],
    ["ERROR", "failed"],
    ["PENDING_DELETE", "unverified"],
    ["DELETED", "unverified"],
  ])("maps provisioning %s to %s without using operating status", async (provisioning_status, expected) => {
    mock.read.mockResolvedValue({ [resource]: { ...component, provisioning_status } });
    const result = await status();
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private-tls-reference");
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.enabled).toHaveBeenCalledExactlyOnceWith({}, "load-balancer", scope.regionId);
    expect(mock.read).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "load-balancer",
      serviceName: "octavia",
      path: `/v2/lbaas/${resource}s/${id}?fields=id&fields=project_id&fields=loadbalancers&fields=provisioning_status`,
      errorMode: "throw",
    });
  });

  it.each([
    { id: otherId },
    { loadbalancers: [{ id: otherId }] },
    { loadbalancers: [{ id: loadBalancerId }, { id: otherId }] },
    { loadbalancers: [] },
    { project_id: "another-project" },
    { project_id: undefined },
  ])("does not settle without verified identity and scope (%j)", async (changes) => {
    mock.read.mockResolvedValue({ [resource]: { ...component, ...changes } });
    await expect(status()).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it.each([
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [429, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not mistake HTTP %s for provisioning failure", async (httpStatus, code, retryable) => {
    mock.read.mockRejectedValue(new OpenStackRequestError(httpStatus, "private upstream failure"));
    const result = await status();
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream failure");
  });

  it("does not read Octavia after invalid input, changed scope, or disabled service", async () => {
    await expect(getOctaviaComponentStatus(scope, { kind: "unsupported", id, loadBalancerId }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(getOctaviaComponentStatus(scope, { kind, id, loadBalancerId: "invalid" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({
      ok: false, result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValue(false);
    await expect(status()).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable", retryable: false },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries network errors and preserves auth redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("unreachable")));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(status()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});

describe.each([
  ["octavia-member-create", "member", `pools/${poolId}/members/${id}`, "pool_id"],
  ["octavia-health-monitor-create", "healthmonitor", `healthmonitors/${id}`, "pools"],
] as const)("%s readback", (kind, resource, path, linkageField) => {
  const pool = { id: poolId, project_id: scope.projectId, loadbalancers: [{ id: loadBalancerId }] };
  const component = {
    id,
    project_id: "PROJECT-A",
    ...(resource === "healthmonitor" ? { pools: [{ id: poolId }] } : {}),
    provisioning_status: "ACTIVE",
    operating_status: "ERROR",
    address: "private-backend-value",
  };
  const status = () => getOctaviaComponentStatus(scope, { kind, id, loadBalancerId, poolId });

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["ACTIVE", "succeeded"],
    ["PENDING_CREATE", "pending"],
    ["ERROR", "failed"],
    ["PENDING_DELETE", "unverified"],
  ])("maps provisioning %s to %s only after verifying the pool", async (provisioning_status, expected) => {
    mock.read.mockResolvedValueOnce({ pool }).mockResolvedValueOnce({ [resource]: { ...component, provisioning_status } });
    const result = await status();
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private-backend-value");
    const request = { regionId: scope.regionId, serviceType: "load-balancer", serviceName: "octavia", errorMode: "throw" };
    expect(mock.read).toHaveBeenNthCalledWith(1, {
      ...request, path: `/v2/lbaas/pools/${poolId}?fields=id&fields=project_id&fields=loadbalancers`,
    });
    expect(mock.read).toHaveBeenNthCalledWith(2, {
      ...request, path: `/v2/lbaas/${path}?fields=id&fields=project_id&fields=${linkageField}&fields=provisioning_status`,
    });
  });

  it.each([
    { loadbalancers: [{ id: otherId }] },
    { id: otherId },
    { project_id: "foreign-project" },
  ])("does not read the component when the pool is unverified (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ pool: { ...pool, ...changes } });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: otherId },
    { project_id: "another-project" },
    { pools: [{ id: otherId }], pool_id: otherId },
  ])("does not settle a mismatched child (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ pool }).mockResolvedValueOnce({ [resource]: { ...component, ...changes } });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it("rejects a missing pool reference before reading Octavia", async () => {
    await expect(getOctaviaComponentStatus(scope, { kind, id, loadBalancerId }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries a transient missing child without reporting failure", async () => {
    mock.read.mockResolvedValueOnce({ pool }).mockRejectedValueOnce(new OpenStackRequestError(404, "not found"));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
  });
});

describe.each([
  ["octavia-member-delete", "member", { pool_id: poolId }],
  ["octavia-health-monitor-delete", "healthmonitor", { pools: [{ id: poolId }] }],
] as const)("%s readback", (kind, resource, linkage) => {
  const member = resource === "member";
  const pool = { id: poolId, project_id: scope.projectId, loadbalancers: [{ id: loadBalancerId }], members: [] };
  const child = { id, project_id: scope.projectId, ...linkage };
  const absent = new OpenStackRequestError(404, "Not found");
  const status = () => getOctaviaComponentStatus(scope, { kind, id, loadBalancerId, poolId });

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["PENDING_DELETE", "pending"],
    ["ACTIVE", "pending"],
    ["ERROR", "failed"],
    ["DELETED", "succeeded"],
  ])("reports verified %s as %s", async (provisioning_status, expected) => {
    mock.read.mockResolvedValueOnce({ pool }).mockResolvedValueOnce({ [resource]: { ...child, provisioning_status } });
    await expect(status()).resolves.toMatchObject({ ok: true, data: expected, scope });
  });

  it.each([
    [undefined, "succeeded"],
    [null, "succeeded"],
    [otherId, "succeeded"],
    [id, "pending"],
  ])("compares the missing child against the pool's exact reference %s", async (ref, expected) => {
    const topology = member
      ? { ...pool, members: ref ? [{ id: ref }] : [] }
      : { ...pool, healthmonitor_id: ref };
    mock.read.mockResolvedValueOnce({ pool: topology }).mockRejectedValueOnce(absent);
    await expect(status()).resolves.toMatchObject({ ok: true, data: expected });
    const request = { regionId: scope.regionId, serviceType: "load-balancer", serviceName: "octavia", errorMode: "throw" };
    expect(mock.read).toHaveBeenNthCalledWith(1, {
      ...request,
      path: `/v2/lbaas/pools/${poolId}?fields=id&fields=project_id&fields=loadbalancers&fields=members${member ? "" : "&fields=healthmonitor_id"}`,
    });
    expect(mock.read).toHaveBeenNthCalledWith(2, {
      ...request,
      path: member ? `/v2/lbaas/pools/${poolId}/members/${id}?fields=id&fields=project_id&fields=pool_id&fields=provisioning_status`
        : `/v2/lbaas/healthmonitors/${id}?fields=id&fields=project_id&fields=pools&fields=provisioning_status`,
    });
  });

  it.each([
    { members: undefined },
    { members: [{}] },
    { healthmonitor_id: "invalid" },
  ])("does not corroborate a 404 with malformed topology (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ pool: { ...pool, ...changes } }).mockRejectedValueOnce(absent);
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it("does not use a different load balancer's pool to verify absence", async () => {
    mock.read.mockResolvedValueOnce({ pool: { ...pool, loadbalancers: [{ id: otherId }] } });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it("does not report success when the child is present in another pool", async () => {
    const elsewhere = member ? { pool_id: otherId } : { pools: [{ id: otherId }] };
    mock.read.mockResolvedValueOnce({ pool })
      .mockResolvedValueOnce({ [resource]: { ...child, ...elsewhere, provisioning_status: "DELETED" } });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });

  it("does not mistake a forbidden child or missing pool for deletion", async () => {
    mock.read.mockResolvedValueOnce({ pool }).mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "permission-denied", retryable: false } });
    mock.read.mockRejectedValueOnce(absent);
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    expect(mock.read).toHaveBeenCalledTimes(3);
  });
});

describe.each(["octavia-l7-policy-delete", "octavia-l7-rule-delete"] as const)("%s readback", (kind) => {
  const isRule = kind === "octavia-l7-rule-delete";
  const target = { kind, id, loadBalancerId, listenerId, ...(isRule ? { policyId } : {}) };
  const listener = { id: listenerId, project_id: scope.projectId, loadbalancers: [{ id: loadBalancerId }] };
  const policy = { id: isRule ? policyId : id, project_id: scope.projectId, listener_id: listenerId };
  const rule = { id, project_id: scope.projectId, l7policy_id: policyId };
  const absent = new OpenStackRequestError(404, "Not found");
  const check = () => getOctaviaComponentStatus(scope, target);
  const mockParents = (references: unknown) => {
    mock.read.mockResolvedValueOnce({ listener: { ...listener, ...(isRule ? {} : { l7policies: references }) } });
    if (isRule) mock.read.mockResolvedValueOnce({ l7policy: { ...policy, rules: references } });
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["PENDING_DELETE", "pending"], ["ACTIVE", "pending"], ["ERROR", "failed"], ["DELETED", "succeeded"],
  ])("reports verified %s as %s", async (provisioning_status, expected) => {
    mockParents([{ id }]);
    mock.read.mockResolvedValueOnce(isRule
      ? { rule: { ...rule, provisioning_status } }
      : { l7policy: { ...policy, provisioning_status } });
    await expect(check()).resolves.toMatchObject({ ok: true, data: expected, scope });
  });

  it.each([
    [[], "succeeded"],
    [[{ id: otherId }], "succeeded"],
    [[{ id }], "pending"],
  ] as const)("checks the exact parent references after a 404 (%j)", async (references, expected) => {
    mockParents(references);
    mock.read.mockRejectedValueOnce(absent);
    await expect(check()).resolves.toMatchObject({ ok: true, data: expected });
    expect(mock.read.mock.calls.map(([request]) => request.path)).toEqual([
      `/v2/lbaas/listeners/${listenerId}?fields=id&fields=project_id&fields=loadbalancers${isRule ? "" : "&fields=l7policies"}`,
      `/v2/lbaas/l7policies/${policy.id}?fields=id&fields=project_id&fields=listener_id&fields=${isRule ? "rules" : "provisioning_status"}`,
      ...(isRule ? [`/v2/lbaas/l7policies/${policyId}/rules/${id}?fields=id&fields=project_id&fields=l7policy_id&fields=provisioning_status`] : []),
    ]);
  });

  it.each([undefined, null, [{}]])("does not accept invalid topology (%j)", async (references) => {
    mockParents(references);
    mock.read.mockRejectedValueOnce(absent);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it("does not settle after the parent is missing or the child read is forbidden", async () => {
    mock.read.mockRejectedValueOnce(absent);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mockParents([]);
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "permission-denied", retryable: false } });
  });

  it("stops at a wrong listener or policy before accepting child evidence", async () => {
    mock.read.mockResolvedValueOnce({ listener: { ...listener, loadbalancers: [{ id: otherId }] } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.read).toHaveBeenCalledTimes(1);
    mock.read.mockResolvedValueOnce({ listener })
      .mockResolvedValueOnce({ l7policy: { ...policy, listener_id: otherId, provisioning_status: "DELETED" } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.read).toHaveBeenCalledTimes(3);
  });

  if (isRule) {
    it("does not infer rule removal from a missing policy or a rule in another policy", async () => {
      mock.read.mockResolvedValueOnce({ listener }).mockRejectedValueOnce(absent);
      await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
      mockParents([]);
      mock.read.mockResolvedValueOnce({ rule: { ...rule, l7policy_id: otherId, provisioning_status: "DELETED" } });
      await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    });
  }
});

describe.each(["octavia-l7-policy-create", "octavia-l7-rule-create"] as const)("%s readback", (kind) => {
  const isRule = kind === "octavia-l7-rule-create";
  const target = { kind, id, loadBalancerId, listenerId, ...(isRule ? { policyId } : {}) };
  const listener = { id: listenerId, project_id: "PROJECT-A", loadbalancers: [{ id: loadBalancerId }] };
  const policy = { id: isRule ? policyId : id, project_id: scope.projectId, listener_id: listenerId };
  const rule = { id, project_id: scope.projectId, key: "Private-Header", value: "private-value" };

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["ACTIVE", "succeeded"],
    ["PENDING_CREATE", "pending"],
    ["ERROR", "failed"],
    ["PENDING_DELETE", "unverified"],
  ])("maps provisioning %s to %s without returning routing settings", async (provisioning_status, expected) => {
    mock.read.mockResolvedValueOnce({ listener })
      .mockResolvedValueOnce({ l7policy: { ...policy, provisioning_status, admin_state_up: false } });
    if (isRule) mock.read.mockResolvedValueOnce({ rule: { ...rule, provisioning_status } });
    const result = await getOctaviaComponentStatus(scope, target);
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toMatch(/Private-Header|private-value/);
    expect(mock.read.mock.calls.map(([request]) => request.path)).toEqual([
      `/v2/lbaas/listeners/${listenerId}?fields=id&fields=project_id&fields=loadbalancers`,
      `/v2/lbaas/l7policies/${policy.id}?fields=id&fields=project_id&fields=listener_id${isRule ? "" : "&fields=provisioning_status"}`,
      ...(isRule ? [`/v2/lbaas/l7policies/${policyId}/rules/${id}?fields=id&fields=project_id&fields=l7policy_id&fields=provisioning_status`] : []),
    ]);
  });

  it("does not read a child from an unverified listener", async () => {
    mock.read.mockResolvedValueOnce({ listener: { ...listener, loadbalancers: [{ id: otherId }] } });
    await expect(getOctaviaComponentStatus(scope, target)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([
    { listener_id: otherId },
    { id: otherId },
    { project_id: "other-project" },
  ])("stops at a mismatched policy (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ listener })
      .mockResolvedValueOnce({ l7policy: { ...policy, ...changes, provisioning_status: "ACTIVE" } });
    await expect(getOctaviaComponentStatus(scope, target)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("does not take a 404 for failure", async () => {
    mock.read.mockResolvedValueOnce({ listener }).mockRejectedValueOnce(new OpenStackRequestError(404, "not found"));
    await expect(getOctaviaComponentStatus(scope, target)).resolves.toMatchObject({
      ok: false, error: { retryable: true },
    });
  });

  if (isRule) {
    it.each([{ l7policy_id: otherId }, { id: otherId }, { project_id: "other-project" }])(
      "does not settle a mismatched rule (%j)", async (changes) => {
        mock.read.mockResolvedValueOnce({ listener }).mockResolvedValueOnce({ l7policy: policy })
          .mockResolvedValueOnce({ rule: { ...rule, ...changes, provisioning_status: "ACTIVE" } });
        await expect(getOctaviaComponentStatus(scope, target)).resolves.toMatchObject({
          ok: false, error: { code: "not-found", retryable: false },
        });
      },
    );
  }
});
