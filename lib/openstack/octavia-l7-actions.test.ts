import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guardMutationContext: vi.fn(),
  executeOpenStackMutation: vi.fn(),
  getLoadBalancer: vi.fn(),
  getLoadBalancerListener: vi.fn(),
  getLoadBalancerPool: vi.fn(),
  listOctaviaL7PolicyRules: vi.fn(),
  getOctaviaListenerL7Policy: vi.fn(),
  listOctaviaListenerL7PolicyOrder: vi.fn(),
}));

vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/openstack/capabilities-server", () => ({
  OCTAVIA_BASELINE_MICROVERSION: "2.0",
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/openstack/octavia-server", () => ({
  getLoadBalancer: mocks.getLoadBalancer,
  getLoadBalancerListener: mocks.getLoadBalancerListener,
  getLoadBalancerPool: mocks.getLoadBalancerPool,
  listOctaviaL7PolicyRules: mocks.listOctaviaL7PolicyRules,
  getOctaviaListenerL7Policy: mocks.getOctaviaListenerL7Policy,
  listOctaviaListenerL7PolicyOrder: mocks.listOctaviaListenerL7PolicyOrder,
}));

import {
  mutateOctaviaL7Action,
  type OctaviaL7Mutation,
} from "./octavia-l7-actions";
import { OpenStackRequestError } from "./request";

const loadBalancerId = "4ed3f70c-5126-470d-be60-3710d8682220";
const listenerId = "620630da-7cc9-45a3-97bc-f519aaa46066";
const poolId = "283d1064-329f-4709-a0ae-764fc80cb23e";
const policyId = "564c3265-5933-44c7-a8da-3101e2e66a29";
const ruleId = "9bc17a79-6c39-447b-9e95-c06bfb3a7e0c";
const otherId = "a34d1dd5-1b92-4551-ab9a-30354c96f614";
const thirdId = "230630da-7cc9-45a3-97bc-f519aaa46066";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const policySettings = {
  name: "api",
  description: "",
  redirect_pool_id: poolId,
};
const pathSettings = {
  type: "PATH",
  value: "/api/",
  compare_type: "STARTS_WITH",
} as const;
const hostnameSettings = {
  type: "HOST_NAME",
  compare_type: "EQUAL_TO",
  value: "App.example.test",
} as const;
const headerSettings = {
  type: "HEADER",
  compare_type: "EQUAL_TO",
  key: "X-Release-Channel",
  value: "Preview-v2",
} as const;
const policy = {
  ...policySettings,
  id: policyId,
  action: "REDIRECT_TO_POOL",
  listener_id: listenerId,
  project_id: scope.projectId,
  provisioning_status: "ACTIVE",
  admin_state_up: false,
  position: 1,
  rules: [{ id: ruleId }],
};
const rule = {
  ...pathSettings,
  id: ruleId,
  project_id: scope.projectId,
  provisioning_status: "ACTIVE",
  admin_state_up: true,
  invert: false,
  key: null,
  l7policy_id: policyId,
};
const policyPath = `/v2/lbaas/l7policies/${policyId}`;
const sourceRule = { id: ruleId, settings: pathSettings };
const mutate = (input: OctaviaL7Mutation) =>
  mutateOctaviaL7Action(scope, loadBalancerId, listenerId, input);
const editPolicy = {
  action: "edit-policy",
  policyId,
  source: policySettings,
  settings: { ...policySettings, name: "application" },
} as const;
const order = { before: [policyId, otherId, thirdId], position: 3 };

describe("Octavia L7 pool routing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: { scope },
    });
    mocks.getLoadBalancer.mockResolvedValue({
      id: loadBalancerId,
      listeners: [{ id: listenerId }],
      provider: "amphorav2",
      provisioning_status: "ACTIVE",
    });
    mocks.getLoadBalancerListener.mockResolvedValue({
      protocol: "HTTP",
      provisioning_status: "ACTIVE",
      l7policies: [{ id: policyId }],
    });
    mocks.getLoadBalancerPool.mockResolvedValue({
      protocol: "HTTP",
      provisioning_status: "ACTIVE",
    });
    mocks.getOctaviaListenerL7Policy.mockResolvedValue(policy);
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([rule]);
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("creates a disabled policy at the cloud's default position on a verified listener and pool", async () => {
    await mutate({ action: "create-policy", settings: policySettings });
    expect(mocks.getLoadBalancerListener).toHaveBeenCalledWith(
      loadBalancerId,
      listenerId,
      scope.regionId,
      scope.projectId,
    );
    expect(mocks.getLoadBalancerPool).toHaveBeenCalledWith(
      loadBalancerId,
      poolId,
      scope.regionId,
      scope.projectId,
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: "/v2/lbaas/l7policies",
        invalidates: expect.arrayContaining([
          `/networking/load-balancers/${loadBalancerId}/listeners/${listenerId}`,
        ]),
        body: {
          l7policy: {
            ...policySettings,
            listener_id: listenerId,
            action: "REDIRECT_TO_POOL",
            admin_state_up: false,
          },
        },
      }),
    );
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ l7policy: policy })).toEqual({ id: policyId });
    expect(() =>
      transform({ l7policy: { ...policy, listener_id: otherId } }),
    ).toThrow();
  });

  it("blocks a foreign, incompatible, or pending target pool", async () => {
    mocks.getLoadBalancerPool
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
      .mockResolvedValueOnce({ protocol: "TCP", provisioning_status: "ACTIVE" })
      .mockResolvedValueOnce({
        protocol: "HTTP",
        provisioning_status: "PENDING_UPDATE",
      });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(
        mutate({ action: "create-policy", settings: policySettings }),
      ).resolves.toMatchObject({ ok: false });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    new OpenStackRequestError(503, "Listener unavailable"),
    new Error("Could not read the listener"),
  ])("marks failed routing preflight as a write not attempted: %s", async (error) => {
    mocks.getLoadBalancerListener.mockRejectedValueOnce(error);
    await expect(
      mutate({ action: "create-policy", settings: policySettings }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-error", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("moves a disabled policy with one Octavia update", async () => {
    mocks.listOctaviaListenerL7PolicyOrder.mockResolvedValue(order.before);
    await expect(mutate({ ...editPolicy, order })).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.listOctaviaListenerL7PolicyOrder).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath,
        body: { l7policy: { ...editPolicy.settings, position: 3 } },
      }),
    );
  });

  it("does not read or send position when only editing settings", async () => {
    await expect(mutate(editPolicy)).resolves.toMatchObject({ ok: true });
    expect(mocks.listOctaviaListenerL7PolicyOrder).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ body: { l7policy: editPolicy.settings } }),
    );
  });

  it.each([
    { latest: null },
    { latest: [policyId, thirdId, otherId] },
    { latest: [policyId, otherId] },
  ])(
    "blocks a move when the current order differs or is unknown: $latest",
    async ({ latest }) => {
      mocks.listOctaviaListenerL7PolicyOrder.mockResolvedValue(latest);
      await expect(mutate({ ...editPolicy, order })).resolves.toMatchObject({
        ok: false,
        error: { code: "conflict" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("blocks a move when the individual policy and collection disagree", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      position: 2,
    });
    mocks.listOctaviaListenerL7PolicyOrder.mockResolvedValue(order.before);
    await expect(mutate({ ...editPolicy, order })).resolves.toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects a move outside the policy list", async () => {
    await expect(
      mutate({ ...editPolicy, order: { ...order, position: 4 } }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
  });

  it("does not look up a policy outside the listener's references", async () => {
    await expect(
      mutate({ action: "delete-policy", policyId: otherId }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.getOctaviaListenerL7Policy).not.toHaveBeenCalled();
  });

  it.each([
    "//host/path",
    "https://host/path",
    "/api?x=1",
    "/api#hash",
    "/some path",
    "/bad%zz",
    "/\nnext",
  ])("rejects a non-path or malformed path: %j", async (value) => {
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        sourceRules: [],
        settings: { ...pathSettings, value },
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
  });

  it("adds an enabled, non-inverted path rule and rejects a stale empty snapshot", async () => {
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        settings: pathSettings,
        sourceRules: [],
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.getOctaviaListenerL7Policy.mockResolvedValueOnce({
      ...policy,
      rules: [],
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await mutate({
      action: "add-rule",
      policyId,
      settings: pathSettings,
      sourceRules: [],
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: policyPath + "/rules",
        body: {
          rule: {
            ...pathSettings,
            invert: false,
            admin_state_up: true,
          },
        },
      }),
    );
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform({ rule })).toEqual({ id: ruleId });
    expect(() =>
      transform({ rule: { ...rule, l7policy_id: otherId } }),
    ).toThrow();
    expect(() =>
      transform({ rule: { ...rule, project_id: "other" } }),
    ).toThrow();
  });

  it.each([
    "*.example.test",
    "https://app.example.test",
    "app.example.test:65536",
    "app.example.test:0",
    "app.example.test:abc",
    "app.example.test:",
    "app.example.test:80:443",
    "app.example.test/",
    "app..example.test",
    "app.example.test..",
    "-app.example.test",
    "app.example.test\n",
    `${"x".repeat(64)}.example.test`,
    "2001:db8::10",
    "[2001:db8::10",
    "[2001:::10]",
    "[2001:db8::10]extra",
    "[2001:db8::10]\n",
    "[2001:db8::10]:65536",
    "[2001:db8::10]:",
    "[2001:db8::10]:443:80",
    "[2001:db8::10]/path",
    "[fe80::1%25eth0]",
    "[192.0.2.10]",
    "[not-ipv6]",
  ])("rejects malformed Host values: %j", async (value) => {
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        sourceRules: [],
        settings: { ...hostnameSettings, value },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
  });

  it.each([
    "App.example.test",
    "App.example.test:8080",
    "App.example.test.:8080",
    "192.0.2.10",
    "[2001:db8::10]",
    "[2001:0DB8::10]:8080",
    "[::ffff:192.0.2.10]:443",
  ])("adds the exact Host value %s", async (value) => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [],
    });
    const settings = { ...hostnameSettings, value };
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await mutate({ action: "add-rule", policyId, settings, sourceRules: [] });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: policyPath + "/rules",
        body: {
          rule: { ...settings, invert: false, admin_state_up: true },
        },
      }),
    );
  });

  it("rejects a non-exact hostname comparison before checking resources", async () => {
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        sourceRules: [],
        settings: { ...hostnameSettings, compare_type: "STARTS_WITH" },
      } as unknown as OctaviaL7Mutation),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
  });

  it("adds the exact header to a disabled, empty policy and checks the saved response", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [],
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await mutate({
      action: "add-rule",
      policyId,
      settings: headerSettings,
      sourceRules: [],
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: `${policyPath}/rules`,
        body: {
          rule: { ...headerSettings, invert: false, admin_state_up: true },
        },
      }),
    );
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    const saved = { ...rule, ...headerSettings, l7policy_id: policyId };
    expect(transform({ rule: saved })).toEqual({ id: ruleId });
    for (const overrides of [
      { key: undefined },
      { key: "X-Other" },
      { value: "preview-v2" },
      { invert: true },
      { admin_state_up: false },
    ]) {
      expect(() => transform({ rule: { ...saved, ...overrides } })).toThrow(
        "requested header rule",
      );
    }
  });

  it("updates the header name and value without changing the rule type or state", async () => {
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      { ...rule, ...headerSettings },
    ]);
    await mutate({
      action: "edit-rule",
      policyId,
      sourceRule: { id: ruleId, settings: headerSettings },
      settings: {
        ...headerSettings,
        key: "X-App-Version",
        value: "release/v2",
      },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: `${policyPath}/rules/${ruleId}`,
        body: {
          rule: {
            compare_type: "EQUAL_TO",
            key: "X-App-Version",
            value: "release/v2",
          },
        },
      }),
    );
  });

  it("rejects edit and deletion when the header name changes but the value does not", async () => {
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      {
        ...rule,
        ...headerSettings,
        key: "X-Other",
      },
    ]);
    const sourceRule = { id: ruleId, settings: headerSettings };
    await expect(
      mutate({
        action: "edit-rule",
        policyId,
        sourceRule,
        settings: { ...headerSettings, value: "stable" },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    await expect(
      mutate({ action: "delete-rule", policyId, sourceRule }),
    ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    { key: undefined },
    { key: "X-Test:" },
    { key: "X-Test\n" },
    { key: "x".repeat(256) },
    { value: "" },
    { value: "preview\r\n" },
    { value: "Preview Stage" },
    { value: "x".repeat(256) },
    { compare_type: "REGEX" },
  ])(
    "rejects unsupported header matches before making requests: %j",
    async (override) => {
      const settings = {
        ...headerSettings,
        ...override,
      } as typeof headerSettings;
      await expect(
        mutate({ action: "add-rule", policyId, settings, sourceRules: [] }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("updates an exact hostname without sending the rule type or allowing it to change", async () => {
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      { ...rule, ...hostnameSettings },
    ]);
    const edit = {
      action: "edit-rule",
      policyId,
      sourceRule: { id: ruleId, settings: hostnameSettings },
    } as const;
    await expect(
      mutate({ ...edit, settings: pathSettings }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    await mutate({
      ...edit,
      settings: { ...hostnameSettings, value: "api.example.test" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath + "/rules/" + ruleId,
        body: { rule: { compare_type: "EQUAL_TO", value: "api.example.test" } },
      }),
    );
  });

  it("enables a policy only if the hostname rule snapshot still matches", async () => {
    const enable = {
      action: "set-enabled",
      policyId,
      enabled: true,
      poolId,
      sourceRules: [{ id: ruleId, settings: hostnameSettings }],
    } satisfies OctaviaL7Mutation;
    await expect(mutate(enable)).resolves.toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      { ...rule, ...hostnameSettings },
    ]);
    await mutate(enable);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath,
        body: { l7policy: { admin_state_up: true } },
      }),
    );
  });

  it("edits an existing bracketed IPv6 Host rule without normalizing it", async () => {
    const existing = { ...hostnameSettings, value: "[2001:db8::10]" };
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      { ...rule, ...existing },
    ]);
    await mutate({
      action: "edit-rule",
      policyId,
      sourceRule: { id: ruleId, settings: existing },
      settings: { ...existing, value: "[2001:0DB8::10]:8080" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath + "/rules/" + ruleId,
        body: {
          rule: { compare_type: "EQUAL_TO", value: "[2001:0DB8::10]:8080" },
        },
      }),
    );
  });

  it("does not activate a ruleless, stale, inverted, disabled or pending rule", async () => {
    const enable = {
      action: "set-enabled",
      policyId,
      enabled: true,
      poolId,
      sourceRules: [sourceRule],
    } satisfies OctaviaL7Mutation;
    await expect(mutate({ ...enable, sourceRules: [] })).resolves.toMatchObject(
      {
        ok: false,
        error: { code: "validation-failed" },
      },
    );
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
    mocks.getOctaviaListenerL7Policy.mockResolvedValueOnce({
      ...policy,
      rules: [],
    });
    await expect(mutate(enable)).resolves.toMatchObject({ ok: false });
    for (const changed of [
      { value: "/other/" },
      { invert: true },
      { admin_state_up: false },
      { provisioning_status: "PENDING_CREATE" },
      { provisioning_status: "ERROR" },
    ]) {
      mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([
        { ...rule, ...changed },
      ]);
      await expect(mutate(enable)).resolves.toMatchObject({ ok: false });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    await mutate(enable);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath,
        body: { l7policy: { admin_state_up: true } },
      }),
    );
  });

  it("updates only the requested path and refuses a write while the policy is enabled", async () => {
    const edit = {
      action: "edit-rule",
      policyId,
      settings: { type: "PATH", value: "/ready", compare_type: "EQUAL_TO" },
      sourceRule,
    } as const;
    mocks.getOctaviaListenerL7Policy.mockResolvedValueOnce({
      ...policy,
      admin_state_up: true,
    });
    await expect(mutate(edit)).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    await mutate(edit);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath + "/rules/" + ruleId,
        body: { rule: { value: "/ready", compare_type: "EQUAL_TO" } },
      }),
    );
  });

  it("requires an empty disabled policy before deleting; otherwise only removes its rule", async () => {
    await expect(
      mutate({ action: "delete-policy", policyId }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    await mutate({ action: "delete-rule", policyId, sourceRule });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: policyPath + "/rules/" + ruleId,
      }),
    );
    expect(mocks.executeOpenStackMutation.mock.calls[0][0].transform(undefined, 204)).toEqual({ id: ruleId });
    mocks.getOctaviaListenerL7Policy.mockResolvedValueOnce({
      ...policy,
      rules: [],
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await mutate({ action: "delete-policy", policyId });
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: policyPath,
      }),
    );
    expect(mocks.executeOpenStackMutation.mock.calls[1][0].transform(undefined, 204)).toEqual({ id: policyId });
  });

  it.each([
    { enabled: false, ruleStatus: "ACTIVE" },
    { enabled: true, ruleStatus: "ERROR" },
  ])(
    "removes an errored policy and its verified rule: %j",
    async ({ enabled, ruleStatus }) => {
      mocks.getOctaviaListenerL7Policy.mockResolvedValue({
        ...policy,
        admin_state_up: enabled,
        provisioning_status: "ERROR",
      });
      mocks.listOctaviaL7PolicyRules.mockResolvedValue([
        {
          ...rule,
          provisioning_status: ruleStatus,
        },
      ]);
      await expect(
        mutate({ action: "delete-rule", policyId, sourceRule }),
      ).resolves.toMatchObject({ ok: false });
      await expect(
        mutate({ action: "delete-policy", policyId }),
      ).resolves.toMatchObject({ ok: false });
      await expect(
        mutate({
          action: "delete-failed-policy",
          policyId,
          poolId,
          sourceRules: [sourceRule],
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.listOctaviaL7PolicyRules).toHaveBeenCalledWith(
        policyId,
        scope.regionId,
        scope.projectId,
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "DELETE",
          path: policyPath,
        }),
      );
    },
  );

  it("also allows recovery of an errored policy with no rules", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [],
      provisioning_status: "ERROR",
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await expect(
      mutate({
        action: "delete-failed-policy",
        policyId,
        poolId,
        sourceRules: [],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.listOctaviaL7PolicyRules).toHaveBeenCalledOnce();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: policyPath,
      }),
    );
    expect(mocks.executeOpenStackMutation.mock.calls[0][0].transform(undefined, 204)).toEqual({ id: policyId });
  });

  it("rejects recovery when the policy or confirmed rule changed or is pending", async () => {
    const failed = { ...policy, provisioning_status: "ERROR" };
    const recovery = {
      action: "delete-failed-policy",
      policyId,
      poolId,
      sourceRules: [sourceRule],
    } satisfies OctaviaL7Mutation;
    for (const overrides of [
      { provisioning_status: "ACTIVE" },
      { provisioning_status: "PENDING_UPDATE" },
      { redirect_pool_id: otherId },
      { rules: [] },
      { rules: [{ id: otherId }] },
      { rules: [{ id: ruleId }, { id: otherId }] },
    ]) {
      mocks.getOctaviaListenerL7Policy.mockResolvedValueOnce({
        ...failed,
        ...overrides,
      });
      await expect(mutate(recovery)).resolves.toMatchObject({ ok: false });
    }
    mocks.getOctaviaListenerL7Policy.mockResolvedValue(failed);
    for (const overrides of [
      { provisioning_status: "PENDING_DELETE" },
      { value: "/another-path/" },
    ]) {
      mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([
        { ...rule, ...overrides },
      ]);
      await expect(mutate(recovery)).resolves.toMatchObject({ ok: false });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("allows disabling an active policy with an errored rule so the rule can be removed", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      admin_state_up: true,
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([
      {
        ...rule,
        provisioning_status: "ERROR",
      },
    ]);
    await expect(
      mutate({
        action: "set-enabled",
        policyId,
        enabled: false,
        poolId,
        sourceRules: [sourceRule],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath,
        body: { l7policy: { admin_state_up: false } },
      }),
    );
  });

  it("disables an active policy confirmed to have no rules", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      admin_state_up: true,
      rules: [],
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([]);
    await expect(
      mutate({
        action: "set-enabled",
        policyId,
        enabled: false,
        poolId,
        sourceRules: [],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.listOctaviaL7PolicyRules).toHaveBeenCalledOnce();
    expect(mocks.getLoadBalancerPool).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: policyPath,
        body: { l7policy: { admin_state_up: false } },
      }),
    );
  });

  it.each([{ rules: [{ id: ruleId }] }, { rules: undefined }])(
    "rejects a ruleless disable snapshot if Octavia returns different or missing rule references: %j",
    async ({ rules }) => {
      mocks.getOctaviaListenerL7Policy.mockResolvedValue({
        ...policy,
        admin_state_up: true,
        rules,
      });
      await expect(
        mutate({
          action: "set-enabled",
          policyId,
          enabled: false,
          poolId,
          sourceRules: [],
        }),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.listOctaviaL7PolicyRules).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("adds a second rule to a disabled policy with a verified first rule", async () => {
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        settings: headerSettings,
        sourceRules: [sourceRule],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: `${policyPath}/rules`,
        body: {
          rule: { ...headerSettings, invert: false, admin_state_up: true },
        },
      }),
    );
  });

  it("requires every current rule to be active and match the confirmed enable snapshot", async () => {
    const header = { ...rule, ...headerSettings, id: otherId };
    const enable = {
      action: "set-enabled",
      policyId,
      enabled: true,
      poolId,
      sourceRules: [sourceRule, { id: otherId, settings: headerSettings }],
    } satisfies OctaviaL7Mutation;
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [{ id: otherId }, { id: ruleId }],
    });
    for (const returned of [
      [rule],
      [rule, rule],
      [rule, { ...header, key: "X-Changed" }],
      [rule, { ...header, provisioning_status: "PENDING_UPDATE" }],
      [rule, { ...header, l7policy_id: thirdId }],
    ]) {
      mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce(returned);
      await expect(mutate(enable)).resolves.toMatchObject({ ok: false });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.listOctaviaL7PolicyRules.mockResolvedValueOnce([header, rule]);
    await expect(mutate(enable)).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: policyPath,
        body: { l7policy: { admin_state_up: true } },
      }),
    );
  });

  it("deletes only the selected rule even if it is not the first reference", async () => {
    const header = { ...rule, ...headerSettings, id: otherId };
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [{ id: ruleId }, { id: otherId }],
    });
    mocks.listOctaviaL7PolicyRules.mockResolvedValue([header, rule]);
    await expect(
      mutate({
        action: "delete-rule",
        policyId,
        sourceRule: { id: otherId, settings: headerSettings },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: `${policyPath}/rules/${otherId}`,
      }),
    );
  });

  it("refuses to delete when the policy omits a rule reported by the nested list", async () => {
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [],
    });
    await expect(
      mutate({ action: "delete-policy", policyId }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects duplicate references in either the submitted snapshot or Octavia's policy", async () => {
    const enable = {
      action: "set-enabled",
      policyId,
      enabled: true,
      poolId,
      sourceRules: [sourceRule, sourceRule],
    } satisfies OctaviaL7Mutation;
    await expect(mutate(enable)).resolves.toMatchObject({ ok: false });
    expect(mocks.getLoadBalancer).not.toHaveBeenCalled();
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: [{ id: ruleId }, { id: ruleId }],
    });
    await expect(
      mutate({ ...enable, sourceRules: [sourceRule] }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.listOctaviaL7PolicyRules).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not add a 51st rule", async () => {
    const sourceRules = Array.from({ length: 50 }, (_, i) => ({
      ...sourceRule,
      id: `${String(i).padStart(8, "0")}-6c39-447b-9e95-c06bfb3a7e0c`,
    }));
    mocks.getOctaviaListenerL7Policy.mockResolvedValue({
      ...policy,
      rules: sourceRules.map(({ id }) => ({ id })),
    });
    await expect(
      mutate({
        action: "add-rule",
        policyId,
        settings: headerSettings,
        sourceRules,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.listOctaviaL7PolicyRules).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
