import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guardMutationContext: vi.fn(),
  openstackRequest: vi.fn(),
  executeOpenStackMutation: vi.fn(),
  discoverComputeCapabilities: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));
vi.mock("./mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: () => true }));
vi.mock("./capabilities-server", () => ({
  discoverComputeCapabilities: mocks.discoverComputeCapabilities,
}));

import { updateInstanceIdentityAction } from "./nova-instance-identity-actions";
import { OpenStackRequestError } from "./request";

const serverId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const expected = { name: "Original", description: "Original note" };
const hostnameKey = "OS-EXT-SRV-ATTR:hostname";
const capabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "2.1", maximum: "2.100" },
};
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
    mocks.discoverComputeCapabilities.mockResolvedValue(capabilities);
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      data: expected,
    });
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
        apiVersion: "compute 2.79",
        errorMode: "throw",
      }),
    );
    expect(mocks.discoverComputeCapabilities).not.toHaveBeenCalled();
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

  it("keeps a failed preflight read retryable and does not issue the write", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(
      new OpenStackRequestError(503, "Unavailable"),
    );
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated" },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "service-error",
        requestAttempted: false,
        retryable: true,
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("preserves service discovery failures known to precede a write", async () => {
    const failure = {
      ok: false,
      error: {
        code: "service-error",
        requestAttempted: false,
        retryable: true,
      },
    };
    mocks.executeOpenStackMutation.mockResolvedValueOnce(failure);
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated" },
      }),
    ).resolves.toEqual(failure);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("does not interpret an explicit rejection as an uncertain save", async () => {
    const failure = {
      ok: false,
      error: { code: "validation-failed", status: 400 },
    };
    mocks.executeOpenStackMutation.mockResolvedValueOnce(failure);
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated" },
      }),
    ).resolves.toEqual(failure);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("confirms the saved hostname and cleared description after an ambiguous response", async () => {
    const original = "original-host";
    const hostname = "changed.example.test";
    mocks.openstackRequest
      .mockResolvedValueOnce(instance({ [hostnameKey]: original }))
      .mockResolvedValueOnce(
        instance({
          name: "Concurrent rename",
          description: null,
          [hostnameKey]: hostname,
        }),
      );
    mocks.executeOpenStackMutation.mockResolvedValueOnce({
      ok: false,
      error: { code: "service-error", status: 502, retryable: true },
    });
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected: { ...expected, hostname: original },
        changes: { hostname, description: "" },
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: { name: "Concurrent rename", description: null, hostname },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiVersion: "compute 2.94",
        path: `/servers/${serverId}`,
      }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      `/compute/instances/${serverId}/overview`,
    );
  });

  it.each([
    ["unchanged", instance()],
    ["partially changed", instance({ name: "Updated" })],
    [
      "another project",
      instance({ tenant_id: "project-b", name: "Updated", description: null }),
    ],
    ["malformed", null],
  ])("blocks a blind retry when readback is %s", async (_, readback) => {
    mocks.openstackRequest
      .mockResolvedValueOnce(instance())
      .mockResolvedValueOnce(readback);
    mocks.executeOpenStackMutation.mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid-response", retryable: true },
    });
    await expect(
      updateInstanceIdentityAction(scope, serverId, {
        expected,
        changes: { name: "Updated", description: "" },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid-response",
        retryable: false,
        message: expect.stringContaining("Nova did not confirm the save"),
      },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ["new-host", "2.90"],
    ["new-host.example.test", "2.94"],
  ])(
    "reads and updates hostname %s using Nova %s",
    async (hostname, version) => {
      mocks.openstackRequest.mockResolvedValue(
        instance({
          [hostnameKey]: "original-host",
          name: "Renamed separately",
        }),
      );
      await updateInstanceIdentityAction(scope, serverId, {
        expected: { ...expected, hostname: "original-host" },
        changes: { hostname },
      });
      expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ apiVersion: `compute ${version}` }),
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          apiVersion: `compute ${version}`,
          method: "PUT",
          path: `/servers/${serverId}`,
          body: { server: { hostname } },
        }),
      );
      const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
      expect(
        transform(
          instance({ [hostnameKey]: hostname, name: "Renamed separately" }),
        ),
      ).toEqual({
        name: "Renamed separately",
        description: expected.description,
        hostname,
      });
      expect(() =>
        transform(instance({ [hostnameKey]: "original-host" })),
      ).toThrow("Nova did not confirm");
    },
  );

  it.each([undefined, "different-host"])(
    "will not update a missing or stale hostname (%s)",
    async (current) => {
      mocks.openstackRequest.mockResolvedValue(
        instance({ [hostnameKey]: current }),
      );
      await expect(
        updateInstanceIdentityAction(scope, serverId, {
          expected: { ...expected, hostname: "original-host" },
          changes: { hostname: "new-host" },
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["new-host", "2.89"],
    ["new-host.example.test", "2.93"],
  ])(
    "does not submit any fields when hostname %s exceeds compute cap %s",
    async (hostname, cap) => {
      mocks.discoverComputeCapabilities.mockResolvedValue({
        ...capabilities,
        configuredMicroversionMaximum: cap,
      });
      await expect(
        updateInstanceIdentityAction(scope, serverId, {
          expected: { ...expected, hostname: "original-host" },
          changes: { hostname, name: "Updated" },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable", retryable: false },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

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
    { name: "Updated", hostname: "new-guest-host" }, // Missing expected hostname.
  ])("rejects invalid or incomplete edits (%j)", async (changes) => {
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
