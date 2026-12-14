import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServiceCatalog: vi.fn(),
  guardMutationContext: vi.fn(),
  revalidatePath: vi.fn(),
  removeSavedResourcePreferences: vi.fn(),
  resolveServiceEndpoint: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceCatalog: mocks.getServiceCatalog,
  resolveServiceEndpoint: mocks.resolveServiceEndpoint,
}));
vi.mock("@/lib/resource-preference-store", () => ({
  removeSavedResourcePreferences: mocks.removeSavedResourcePreferences,
}));

import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { metricsRegistry, resetMetricsForTests } from "@/lib/metrics";

const scope = { projectId: "project-a", regionId: "RegionOne" };

describe("OpenStack mutation executor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.getServiceCatalog.mockResolvedValue([]);
    mocks.removeSavedResourcePreferences.mockResolvedValue(0);
    mocks.resolveServiceEndpoint.mockReturnValue("https://nova.example/v2.1");
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: { projectToken: "token", scope },
    });
  });

  afterEach(() => {
    resetMetricsForTests();
    vi.unstubAllEnvs();
  });

  it("returns permission failures without exposing a service response body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"forbidden":{"message":"internal policy details"}}', {
        status: 403,
        headers: { "x-openstack-request-id": "request-123" },
      }),
    );

    const result = await executeOpenStackMutation({
      actionLabel: "delete this instance",
      method: "DELETE",
      path: "/servers/server-a",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance deletion requested.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "permission-denied",
        message:
          "Your current role does not have permission to delete this instance.",
        requestId: "request-123",
      },
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.removeSavedResourcePreferences).not.toHaveBeenCalled();
  });

  it("returns public OpenStack validation details for rejected input", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        {
          errors: [
            {
              detail:
                "Invalid input for field/attribute node_count. Value: -1.",
            },
          ],
        },
        { status: 400 },
      ),
    );

    const result = await executeOpenStackMutation({
      actionLabel: "create a node group",
      body: { node_count: -1 },
      method: "POST",
      path: "/clusters/cluster-a/nodegroups",
      scope,
      serviceName: "magnum",
      serviceType: "container-infra",
      successMessage: "Node group creation requested.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "Invalid input for field/attribute node_count. Value: -1.",
      },
    });
  });

  it("returns transformed data and invalidates affected routes on success", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { server: { id: "server-a", name: "api" } },
        { status: 202 },
      ),
    );

    const result = await executeOpenStackMutation<{ id: string }>({
      actionLabel: "launch an instance",
      body: { server: { name: "api" } },
      invalidates: ["/compute", "/compute/instances", "/compute"],
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance api is being created.",
      removedResource: { kind: "instance", id: "server-a" },
      transform: (payload) => (payload as { server: { id: string } }).server,
    });

    expect(result).toMatchObject({
      ok: true,
      data: { id: "server-a" },
      scope,
      status: "success",
    });
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ["/compute"],
      ["/compute/instances"],
    ]);
    expect(mocks.removeSavedResourcePreferences).toHaveBeenCalledWith(
      [{ kind: "instance", id: "server-a" }],
      scope,
    );
  });

  it("sends a raw body unmodified with its media type and refuses redirects", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ id: "import-task" }, { status: 202 }));
    const text = '$ORIGIN example.test.\n@ IN TXT "testing"\n';
    await expect(
      executeOpenStackMutation({
        actionLabel: "import a DNS zone",
        endpointOverride: "https://designate.example/v2/",
        path: "/zones/tasks/imports",
        rawBody: { contentType: "text/dns", text },
        method: "POST",
        scope,
        serviceName: "designate",
        serviceType: "dns",
        successMessage: "Zone import requested.",
      }),
    ).resolves.toMatchObject({ ok: true, data: { id: "import-task" } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://designate.example/v2/zones/tasks/imports",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "text/dns", "X-Auth-Token": "token" },
        body: text,
        redirect: "error",
      }),
    );
  });

  it("rejects mutations above the configured regional microversion ceiling", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_COMPUTE", "2.95");
    vi.stubEnv("SUNRISE_API_MICROVERSION_COMPUTE_REGIONONE", "2.90");
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "update this attachment",
      apiVersion: "compute 2.91",
      method: "PUT",
      path: "/servers/server-a/os-volume_attachments/volume-a",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Attachment updated.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: expect.stringContaining("configured maximum 2.90"),
        retryable: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects Cinder mutations above the configured volume ceiling", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_VOLUME_REGIONONE", "3.65");
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "create a snapshot",
      apiVersion: "volume 3.66",
      method: "POST",
      path: "/snapshots",
      scope,
      serviceName: "cinder",
      serviceType: "volumev3",
      successMessage: "Snapshot creation requested.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: expect.stringContaining("configured maximum 3.65"),
        retryable: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects Manila mutations above the configured share ceiling", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_SHARE_REGIONONE", "2.69");
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "add a share network subnet",
      apiVersion: "2.70",
      apiVersionHeader: "X-OpenStack-Manila-API-Version",
      method: "POST",
      path: "/project-a/share-networks/network-a/subnets",
      scope,
      serviceName: "manila",
      serviceType: "sharev2",
      successMessage: "Share network subnet creation requested.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: expect.stringContaining("configured maximum 2.69"),
        retryable: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records response body stream failures", async () => {
    vi.stubEnv("SUNRISE_METRICS_ENABLED", "true");
    resetMetricsForTests();
    const response = new Response(null, {
      status: 202,
      headers: { "x-openstack-request-id": "request-body-failed" },
    });
    vi.spyOn(response, "text").mockRejectedValue(
      new TypeError("response stream terminated"),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

    const result = await executeOpenStackMutation({
      actionLabel: "launch an instance",
      body: { server: { name: "api" } },
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance api is being created.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "invalid-response",
        requestId: "request-body-failed",
        retryable: true,
      },
    });
    expect(await metricsRegistry()!.metrics()).toContain(
      'sunrise_openstack_requests_total{method="POST",outcome="body_error",service_type="compute",status_code="202"} 1',
    );
  });

  it("records transform failures without counting the response as successful", async () => {
    vi.stubEnv("SUNRISE_METRICS_ENABLED", "true");
    resetMetricsForTests();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ unexpected: true }, { status: 202 }),
    );
    const transform = vi.fn(() => {
      throw new TypeError("missing server payload");
    });

    const result = await executeOpenStackMutation({
      actionLabel: "launch an instance",
      body: { server: { name: "api" } },
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance api is being created.",
      transform,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid-response", retryable: true },
    });
    expect(transform).toHaveBeenCalledExactlyOnceWith({ unexpected: true }, 202);
    const metrics = await metricsRegistry()!.metrics();
    expect(metrics).toContain(
      'sunrise_openstack_requests_total{method="POST",outcome="payload_error",service_type="compute",status_code="202"} 1',
    );
    expect(metrics).not.toContain(
      'sunrise_openstack_requests_total{method="POST",outcome="success",service_type="compute",status_code="202"}',
    );
  });

  it("keeps a successful mutation successful when preference cleanup fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 204 }),
    );
    mocks.removeSavedResourcePreferences.mockRejectedValue(
      new Error("cookie unavailable"),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await executeOpenStackMutation({
      actionLabel: "delete this instance",
      method: "DELETE",
      path: "/servers/server-a",
      removedResource: { kind: "instance", id: "server-a" },
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance deletion requested.",
    });

    expect(result).toMatchObject({ ok: true, status: "success" });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("preference-cleanup-failed"),
    );
    expect(warn.mock.calls[0]?.[0]).toContain("resourceKind=instance");
    expect(warn.mock.calls[0]?.[0]).not.toContain("server-a");
  });

  it("does not contact a service when the rendered context is stale", async () => {
    mocks.guardMutationContext.mockResolvedValue({
      ok: false,
      result: {
        ok: false,
        status: "error",
        error: {
          code: "context-changed",
          message: "The active project changed.",
          retryable: true,
        },
        scope,
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "launch an instance",
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance is being created.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.getServiceCatalog).not.toHaveBeenCalled();
    expect(mocks.resolveServiceEndpoint).not.toHaveBeenCalled();
  });

  it("returns a retryable error when service discovery fails", async () => {
    mocks.getServiceCatalog.mockResolvedValue(null);
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "launch an instance",
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance is being created.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-error",
        message:
          "Cloud service discovery is temporarily unavailable. Try again shortly.",
        retryable: true,
        requestAttempted: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.resolveServiceEndpoint).not.toHaveBeenCalled();
  });

  it("reports a genuinely absent endpoint as non-retryable", async () => {
    mocks.resolveServiceEndpoint.mockReturnValue(null);
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await executeOpenStackMutation({
      actionLabel: "launch an instance",
      method: "POST",
      path: "/servers",
      scope,
      serviceName: "nova",
      serviceType: "compute",
      successMessage: "Instance is being created.",
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: "nova is not available in RegionOne.",
        retryable: false,
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
