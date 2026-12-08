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

import {
  getNovaHostnameSupport,
  getNovaInstanceConfiguration,
} from "./nova-instance-configuration-actions";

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

describe("reading Nova instance configuration", () => {
  it("uses one read for the pin and hostname without exposing unrelated server fields", async () => {
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        "OS-EXT-AZ:availability_zone": "host-zone",
        "OS-EXT-SRV-ATTR:hostname": "web-01.example.org",
        "OS-EXT-SRV-ATTR:host": "hypervisor",
        pinned_availability_zone: "pinned-zone",
        user_data: "unrelated",
      },
    });

    const result = await getNovaInstanceConfiguration(scope, id.toUpperCase());
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data).toEqual({
        status: "available",
        hostname: "web-01.example.org",
        qualifiedHostnamesSupported: true,
        pinnedAvailabilityZone: "pinned-zone",
        pinSupported: true,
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
      await expect(
        getNovaInstanceConfiguration(scope, id),
      ).resolves.toMatchObject({
        ok: true,
        data: {
          status: "available",
          pinnedAvailabilityZone: pin,
          pinSupported: true,
        },
      });
    },
  );

  it.each([
    { ...capabilities, microversions: { minimum: "2.1", maximum: "2.89" } },
    { ...capabilities, configuredMicroversionMaximum: "2.79" },
  ])(
    "skips the extra read when discovery or the deployment cap excludes 2.90",
    async (limits) => {
      mocks.discover.mockResolvedValue(limits);
      await expect(
        getNovaInstanceConfiguration(scope, id),
      ).resolves.toMatchObject({
        ok: true,
        data: { status: "unsupported" },
      });
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it("falls back to the hostname microversion when the pin is unsupported", async () => {
    mocks.discover.mockResolvedValue({
      ...capabilities,
      configuredMicroversionMaximum: "2.94",
    });
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        "OS-EXT-SRV-ATTR:hostname": "web-01.example.org",
        pinned_availability_zone: "not negotiated",
      },
    });
    await expect(
      getNovaInstanceConfiguration(scope, id),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        status: "available",
        hostname: "web-01.example.org",
        pinSupported: false,
        pinnedAvailabilityZone: undefined,
      },
    });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ apiVersion: "compute 2.90" }),
    );
  });

  it("does not speculate on a version after unavailable discovery", async () => {
    mocks.discover.mockResolvedValue({ discoveryStatus: "unavailable" });
    await expect(
      getNovaInstanceConfiguration(scope, id),
    ).resolves.toMatchObject({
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
    await expect(
      getNovaInstanceConfiguration(scope, id),
    ).resolves.toMatchObject({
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
      await expect(
        getNovaInstanceConfiguration(scope, id),
      ).resolves.toMatchObject({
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
    await expect(
      getNovaInstanceConfiguration(scope, id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    await expect(
      getNovaInstanceConfiguration(scope, "bad-id"),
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
      await expect(
        getNovaInstanceConfiguration(scope, id),
      ).rejects.toMatchObject({
        digest: expect.stringContaining(";/auth/refresh;"),
      });
    },
  );
});

describe("checking Nova hostname support", () => {
  it("does not discover compute using another project's scope", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getNovaHostnameSupport(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    expect(mocks.discover).not.toHaveBeenCalled();
  });

  it("does not discover disabled compute", async () => {
    mocks.enabled.mockReturnValue(false);
    await expect(getNovaHostnameSupport(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: false },
    });
    expect(mocks.discover).not.toHaveBeenCalled();
  });
});
