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
  NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION: "2.85",
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import {
  getNovaHostnameSupport,
  getNovaInstanceConfiguration,
} from "./nova-instance-configuration-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "00000000-0000-4000-8000-00000000001a";
const groupId = "00000000-0000-4000-8000-00000000001b";
const peerId = "00000000-0000-4000-8000-00000000001c";
const capabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "2.1", maximum: "2.96" },
};
const capabilitiesWithHints = {
  ...capabilities,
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
        attachmentPolicySupport: expect.objectContaining({ status: "supported", requestedMicroversion: "2.85" }),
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

  it("reads only recognized scheduling hints with the existing configuration in one request", async () => {
    mocks.discover.mockResolvedValue(capabilitiesWithHints);
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        "OS-EXT-SRV-ATTR:hostname": "web-01",
        pinned_availability_zone: "pinned-zone",
        scheduler_hints: {
          group: [groupId.toUpperCase()],
          same_host: [peerId.toUpperCase(), peerId],
          different_host: id,
          target_cell: ["internal-cell"],
          query: ["internal-host-filter"],
          custom_hint: ["not exposed"],
        },
      },
    });
    const result = await getNovaInstanceConfiguration(scope, id);
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data).toEqual({
        status: "available",
        attachmentPolicySupport: expect.objectContaining({ status: "supported", requestedMicroversion: "2.85" }),
        hostname: "web-01",
        qualifiedHostnamesSupported: true,
        pinnedAvailabilityZone: "pinned-zone",
        pinSupported: true,
        schedulerHints: {
          group: groupId,
          sameHostIds: [peerId],
          differentHostIds: [id],
        },
      });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ apiVersion: "compute 2.100" }),
    );
  });

  it("keeps attachment policy support even when there is no hostname read", async () => {
    mocks.discover.mockResolvedValue({
      ...capabilities,
      microversions: { minimum: "2.1", maximum: "2.88" },
    });
    await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
      ok: true,
      data: {
        status: "unsupported",
        attachmentPolicySupport: { status: "supported", requestedMicroversion: "2.85" },
      },
    });
    expect(mocks.discover).toHaveBeenCalledExactlyOnceWith(scope.regionId);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("ignores malformed hints without hiding valid hints or the rest of Configuration", async () => {
    mocks.discover.mockResolvedValue(capabilitiesWithHints);
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        scheduler_hints: {
          group: groupId,
          same_host: [peerId, "not-an-id"],
          different_host: { id },
        },
      },
    });
    await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
      ok: true,
      data: {
        status: "available",
        schedulerHints: { group: groupId, sameHostIds: [], differentHostIds: [] },
      },
    });
  });

  it.each([
    { source: "missing", value: undefined },
    { source: "null", value: null },
    { source: "empty", value: {} },
    { source: "operator-only", value: { target_cell: ["private"] } },
    { source: "invalid", value: [] },
  ])(
    "does not expose hints when the field is $source",
    async ({ value }) => {
      mocks.discover.mockResolvedValue(capabilitiesWithHints);
      mocks.request.mockResolvedValue({
        server: { id, tenant_id: scope.projectId, scheduler_hints: value },
      });
      await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
        ok: true,
        data: { status: "available", schedulerHints: undefined },
      });
    },
  );

  it("honors a microversion cap below 2.100, even if a response includes hints", async () => {
    mocks.discover.mockResolvedValue({
      ...capabilitiesWithHints,
      configuredMicroversionMaximum: "2.99",
    });
    mocks.request.mockResolvedValue({
      server: {
        id,
        tenant_id: scope.projectId,
        scheduler_hints: { group: [groupId] },
      },
    });
    await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
      ok: true,
      data: { status: "available", schedulerHints: undefined },
    });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ apiVersion: "compute 2.96" }),
    );
  });

  it("retries at the baseline when Nova rejects the scheduling-hints microversion", async () => {
    mocks.discover.mockResolvedValue(capabilitiesWithHints);
    mocks.request
      .mockRejectedValueOnce(new OpenStackRequestError(406, "Not Acceptable"))
      .mockResolvedValueOnce({
        server: {
          id,
          tenant_id: scope.projectId,
          pinned_availability_zone: "nova",
        },
      });
    await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
      ok: true,
      data: { pinnedAvailabilityZone: "nova", schedulerHints: undefined },
    });
    expect(
      mocks.request.mock.calls.map(([request]) => request.apiVersion),
    ).toEqual(["compute 2.100", "compute 2.96"]);
  });

  it("does not retry a forbidden scheduling-hints read", async () => {
    mocks.discover.mockResolvedValue(capabilitiesWithHints);
    mocks.request.mockRejectedValue(new OpenStackRequestError(403, "Forbidden"));
    await expect(getNovaInstanceConfiguration(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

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
      microversions: { minimum: "2.97", maximum: "2.99" },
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
