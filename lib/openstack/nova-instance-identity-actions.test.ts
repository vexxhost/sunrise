import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guardMutationContext: vi.fn(),
  openstackRequest: vi.fn(),
  executeOpenStackMutation: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));
vi.mock("./mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));

import { updateInstanceIdentityAction } from "./nova-instance-identity-actions";

const serverId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const expected = { name: "Original", description: "Original note" };
const instance = (fields: Record<string, unknown> = {}) => ({
  server: { id: serverId, tenant_id: scope.projectId, ...expected, ...fields },
});

describe("updateInstanceIdentityAction", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: { projectToken: "test-token", scope },
    });
    mocks.openstackRequest.mockResolvedValue(instance());
  });

  it("writes only the changed field, leaving an independently changed description intact", async () => {
    mocks.openstackRequest.mockResolvedValue(
      instance({ description: "Another operator's note" }),
    );
    await updateInstanceIdentityAction(scope, serverId, {
      expected,
      changes: { name: " Updated " },
    });

    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/servers/${serverId}`,
        errorMode: "throw",
      }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PUT",
        path: `/servers/${serverId}`,
        apiVersion: "compute 2.79",
        body: { server: { name: "Updated" } },
        scope,
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(
      transform(
        instance({ name: "Updated", description: "Another operator's note" }),
      ),
    ).toEqual({ name: "Updated", description: "Another operator's note" });
    expect(() => transform(instance())).toThrow("Nova did not confirm");
  });

  it("sends null to clear a description without renaming the instance", async () => {
    await updateInstanceIdentityAction(scope, serverId, {
      expected,
      changes: { description: " " },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({ body: { server: { description: null } } }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(instance({ description: null }))).toEqual({
      name: expected.name,
      description: null,
    });
  });

  it("rejects a stale change to the same field", async () => {
    mocks.openstackRequest.mockResolvedValue(instance({ name: "Newer name" }));
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "My edit" },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not mutate an instance from a different project", async () => {
    mocks.openstackRequest.mockResolvedValue(
      instance({ tenant_id: "project-b" }),
    );
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated" },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not read or write after a project or region switch", async () => {
    const result = {
      ok: false,
      status: "error",
      error: { code: "context-changed" },
    };
    mocks.guardMutationContext.mockResolvedValue({ ok: false, result });
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated" },
      }),
    ).resolves.toEqual(result);
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { name: " " },
    { description: "x".repeat(256) },
    { description: "First line\nSecond line" },
    { name: "Updated", hostname: "new-guest-host" },
  ])("rejects invalid or unsupported edits (%j)", async (changes) => {
    await expect(
      updateInstanceIdentityAction(scope, serverId, { expected, changes }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.guardMutationContext).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
