import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServiceEndpoint: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.getServiceEndpoint,
}));

import {
  isOpenStackNotFoundError,
  OpenStackRequestError,
  OpenStackResponseTooLargeError,
} from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import { metricsRegistry, resetMetricsForTests } from "@/lib/metrics";

describe("server-only OpenStack requests", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ keystoneProjectToken: "token" });
    mocks.getServiceEndpoint.mockResolvedValue(
      "https://compute.example.test/v2.1",
    );
  });

  afterEach(() => {
    resetMetricsForTests();
    vi.unstubAllEnvs();
  });

  it("keeps request paths on the trusted endpoint origin", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    await openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "https://attacker.example/request?value=1",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://compute.example.test/v2.1/request?value=1",
      expect.any(Object),
    );
  });

  it("uses a trusted server-provided endpoint override", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ credentials: [] })));
    vi.stubGlobal("fetch", fetchMock);

    await openstackRequest({
      regionId: "",
      serviceType: "identity",
      serviceName: "keystone",
      endpointOverride: "https://identity.example.test/v3",
      path: "/users/user/application_credentials",
    });

    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://identity.example.test/v3/users/user/application_credentials",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("accepts explicitly allowed discovery response statuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ versions: [] }), {
          status: 300,
          statusText: "Multiple Choices",
        }),
      ),
    );

    await expect(
      openstackRequest({
        acceptedStatuses: [300],
        regionId: "RegionOne",
        serviceType: "compute",
        serviceName: "nova",
        path: "/",
      }),
    ).resolves.toEqual({ versions: [] });
  });

  it("passes the intact response body to an endpoint-specific JSON parser", async () => {
    const body = '{"count":18446744073709551615}';
    const parseJson = vi.fn(() => ({ count: "18446744073709551615" }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));

    await expect(
      openstackRequest({
        regionId: "RegionOne",
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/network-ip-availabilities/network-a",
        parseJson,
      }),
    ).resolves.toEqual({ count: "18446744073709551615" });
    expect(parseJson).toHaveBeenCalledWith(body, expect.any(Headers));
  });

  it("makes upstream response headers available to a trusted parser", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response('{"metadata":{}}', { headers: { ETag: "revision" } }),
    ));
    await expect(openstackRequest({
      regionId: "RegionOne",
      serviceType: "volumev3",
      serviceName: "cinder",
      path: "/volumes/volume-a/metadata",
      parseJson: (text, headers) => ({ body: JSON.parse(text), etag: headers.get("etag") }),
    })).resolves.toEqual({ body: { metadata: {} }, etag: "revision" });
  });

  it("decodes an exact-size bounded response even across UTF-8 chunk boundaries", async () => {
    const bytes = new TextEncoder().encode('{"output":"\u00e9"}');
    const response = new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "/servers/server-a/action",
      maxResponseBytes: bytes.length,
      errorMode: "throw",
    })).resolves.toEqual({ output: "\u00e9" });
  });

  it("cancels the response stream when actual bytes exceed the limit", async () => {
    const cancel = vi.fn();
    const parseJson = vi.fn();
    const response = new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(Uint8Array.of(1, 2));
      },
      cancel,
    }), { headers: { "content-length": "1" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "/servers/server-a/action",
      maxResponseBytes: 3,
      errorMode: "throw",
      parseJson,
    })).rejects.toBeInstanceOf(OpenStackResponseTooLargeError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(parseJson).not.toHaveBeenCalled();
  });

  it("rejects reads above the configured regional microversion ceiling", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_COMPUTE", "2.95");
    vi.stubEnv("SUNRISE_API_MICROVERSION_COMPUTE_REGIONONE", "2.90");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openstackRequest({
        apiVersion: "compute 2.91",
        errorMode: "throw",
        regionId: "RegionOne",
        serviceType: "compute",
        serviceName: "nova",
        path: "/servers/detail",
      }),
    ).rejects.toThrow("exceeds the configured maximum 2.90");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects Cinder reads above the configured volume ceiling", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_VOLUME_REGIONONE", "3.65");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openstackRequest({
        apiVersion: "volume 3.66",
        errorMode: "throw",
        regionId: "RegionOne",
        serviceType: "volumev3",
        serviceName: "cinder",
        path: "/volumes/detail",
      }),
    ).rejects.toThrow("exceeds the configured maximum 3.65");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces Magnum ceilings and sends its service microversion header", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_CONTAINER_INFRA_REGIONONE", "1.13");
    mocks.getServiceEndpoint.mockResolvedValue(
      "https://container-infra.example.test/v1",
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ clusters: [] })));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openstackRequest({
        apiVersion: "container-infra 1.14",
        errorMode: "throw",
        regionId: "RegionOne",
        serviceType: "container-infra",
        serviceName: "magnum",
        path: "/clusters/detail",
      }),
    ).rejects.toThrow("exceeds the configured maximum 1.13");
    expect(fetchMock).not.toHaveBeenCalled();

    await openstackRequest({
      apiVersion: "container-infra 1.13",
      errorMode: "throw",
      regionId: "RegionOne",
      serviceType: "container-infra",
      serviceName: "magnum",
      path: "/clusters/detail",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://container-infra.example.test/v1/clusters/detail",
      expect.objectContaining({
        headers: expect.objectContaining({
          "OpenStack-API-Version": "container-infra 1.13",
        }),
      }),
    );
  });

  it("enforces Octavia ceilings and sends the Load Balancing API header", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_LOAD_BALANCER_REGIONONE", "2.14");
    mocks.getServiceEndpoint.mockResolvedValue(
      "https://load-balancer.example.test",
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ availability_zones: [] })),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openstackRequest({
        apiVersion: "load-balancer 2.15",
        errorMode: "throw",
        regionId: "RegionOne",
        serviceType: "load-balancer",
        serviceName: "octavia",
        path: "/v2/lbaas/availabilityzones",
      }),
    ).rejects.toThrow("exceeds the configured maximum 2.14");
    expect(fetchMock).not.toHaveBeenCalled();

    await openstackRequest({
      apiVersion: "load-balancer 2.14",
      errorMode: "throw",
      regionId: "RegionOne",
      serviceType: "load-balancer",
      serviceName: "octavia",
      path: "/v2/lbaas/availabilityzones",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://load-balancer.example.test/v2/lbaas/availabilityzones",
      expect.objectContaining({
        headers: expect.objectContaining({
          "OpenStack-API-Version": "load-balancer 2.14",
        }),
      }),
    );
  });

  it("enforces Manila ceilings and sends its custom microversion header", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_SHARE_REGIONONE", "2.69");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ shares: [] })));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openstackRequest({
        apiVersion: "2.70",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
        errorMode: "throw",
        regionId: "RegionOne",
        serviceType: "sharev2",
        serviceName: "manila",
        path: "/project-a/shares/detail",
      }),
    ).rejects.toThrow("exceeds the configured maximum 2.69");
    expect(fetchMock).not.toHaveBeenCalled();

    await openstackRequest({
      apiVersion: "2.69",
      apiVersionHeader: "X-OpenStack-Manila-API-Version",
      errorMode: "throw",
      regionId: "RegionOne",
      serviceType: "sharev2",
      serviceName: "manila",
      path: "/project-a/shares/detail",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://compute.example.test/v2.1/project-a/shares/detail",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-OpenStack-Manila-API-Version": "2.69",
        }),
      }),
    );
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(request.headers).not.toHaveProperty("OpenStack-API-Version");
  });

  it("records response body stream failures without counting success", async () => {
    vi.stubEnv("SUNRISE_METRICS_ENABLED", "true");
    resetMetricsForTests();
    const response = new Response(null, {
      status: 200,
      headers: { "x-openstack-request-id": "request-body-failed" },
    });
    vi.spyOn(response, "text").mockRejectedValue(
      new TypeError("response stream terminated"),
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "/servers/detail",
    });

    expect(result).toBeNull();
    const metrics = await metricsRegistry()!.metrics();
    expect(metrics).toContain(
      'sunrise_openstack_requests_total{method="GET",outcome="body_error",service_type="compute",status_code="200"} 1',
    );
    expect(metrics).not.toContain(
      'sunrise_openstack_requests_total{method="GET",outcome="success",service_type="compute",status_code="200"}',
    );
  });

  it("treats an intentionally empty response as successful", async () => {
    vi.stubEnv("SUNRISE_METRICS_ENABLED", "true");
    resetMetricsForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    );

    const result = await openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "/servers/server-a/action",
      method: "POST",
    });

    expect(result).toBeNull();
    expect(await metricsRegistry()!.metrics()).toContain(
      'sunrise_openstack_requests_total{method="POST",outcome="success",service_type="compute",status_code="204"} 1',
    );
  });

  it("redirects a missing project token without logging an expected expiry", async () => {
    mocks.getSession.mockResolvedValue({});
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    await expect(
      openstackRequest({
        regionId: "RegionOne",
        serviceType: "compute",
        serviceName: "nova",
        path: "/servers/detail",
      }),
    ).rejects.toThrow("redirect:/auth/refresh");

    expect(consoleError).not.toHaveBeenCalled();
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("throws a typed 404 without logging when detail recovery is enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 404, statusText: "Not Found" }),
        ),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const request = openstackRequest({
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: "/servers/removed",
      errorMode: "throw",
    });

    const error = await request.catch((caught) => caught);

    expect(error).toBeInstanceOf(OpenStackRequestError);
    expect(isOpenStackNotFoundError(error)).toBe(true);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("does not classify permission failures as missing resources", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 403, statusText: "Forbidden" }),
        ),
    );

    await expect(
      openstackRequest({
        regionId: "RegionOne",
        serviceType: "compute",
        serviceName: "nova",
        path: "/servers/restricted",
        errorMode: "throw",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError &&
        error.status === 403 &&
        !isOpenStackNotFoundError(error),
    );
  });

  it("recognizes a typed 404 after an error crosses a framework boundary", () => {
    expect(
      isOpenStackNotFoundError({
        name: "OpenStackRequestError",
        status: 404,
      }),
    ).toBe(true);
  });
});
