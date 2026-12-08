import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  discover: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./capabilities-server", () => ({
  discoverComputeCapabilities: mocks.discover,
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import { getNovaInstancePlacement } from "./nova-instance-placement-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "00000000-0000-4000-8000-00000000001a";
const capabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "2.1", maximum: "2.100" },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.enabled.mockReturnValue(true);
  mocks.discover.mockResolvedValue(capabilities);
});

describe("reading Nova instance placement", () => {
  it("uses the first supported pin microversion and returns only the pin, not other server fields", async () => {
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        "OS-EXT-AZ:availability_zone": "host-zone",
        pinned_availability_zone: "pinned-zone",
        user_data: "unrelated",
      },
    });

    const result = await getNovaInstancePlacement(scope, id.toUpperCase());
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data).toEqual({
        status: "available",
        pinnedAvailabilityZone: "pinned-zone",
      });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith({
      serviceType: "compute",
      serviceName: "nova",
      apiVersion: "compute 2.96",
      regionId: scope.regionId,
      path: `/servers/${id}`,
      errorMode: "throw",
    });
  });

  it.each([null, undefined])(
    "preserves the distinction between absent and explicitly unpinned (%s)",
    async (pin) => {
      mocks.request.mockResolvedValue({
        server: {
          id,
          tenant_id: scope.projectId,
          pinned_availability_zone: pin,
        },
      });
      await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
        ok: true,
        data: { status: "available", pinnedAvailabilityZone: pin },
      });
    },
  );

  it.each([
    { ...capabilities, microversions: { minimum: "2.1", maximum: "2.95" } },
    { ...capabilities, configuredMicroversionMaximum: "2.79" },
  ])(
    "skips the extra read when discovery or the deployment cap excludes 2.96",
    async (limits) => {
      mocks.discover.mockResolvedValue(limits);
      await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
        ok: true,
        data: { status: "unsupported" },
      });
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it("does not speculate on a version after unavailable discovery", async () => {
    mocks.discover.mockResolvedValue({ discoveryStatus: "unavailable" });
    await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: true },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("uses the cloud's minimum if it is newer than 2.96", async () => {
    mocks.discover.mockResolvedValue({
      ...capabilities,
      microversions: { minimum: "2.97", maximum: "2.100" },
    });
    mocks.request.mockResolvedValue({
      server: { id, tenant_id: scope.projectId },
    });
    await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.request).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "compute 2.97" }),
    );
  });

  it.each([
    { id, tenant_id: "another-project" },
    { id: "00000000-0000-4000-8000-00000000001b", tenant_id: scope.projectId },
  ])(
    "rejects placement data for a different instance or project",
    async (server) => {
      mocks.request.mockResolvedValue({
        server: { ...server, pinned_availability_zone: "not visible" },
      });
      await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found" },
      });
    },
  );

  it("does not query Nova when the project changes or the instance ID is invalid", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getNovaInstancePlacement(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    await expect(
      getNovaInstancePlacement(scope, "bad-id"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.discover).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["discover", "request"] as const)(
    "preserves an authentication redirect from %s",
    async (source) => {
      mocks[source].mockImplementationOnce(() => redirect("/auth/refresh"));
      await expect(getNovaInstancePlacement(scope, id)).rejects.toMatchObject({
        digest: expect.stringContaining(";/auth/refresh;"),
      });
    },
  );
});
