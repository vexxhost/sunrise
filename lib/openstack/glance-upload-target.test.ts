import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createImageAction: vi.fn(),
  getServiceEndpoint: vi.fn(),
  guardMutationContext: vi.fn(),
  unavailableServiceRouteResponse: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/openstack/glance-actions", () => ({
  createImageAction: mocks.createImageAction,
}));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.getServiceEndpoint,
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/service-route-guard", () => ({
  unavailableServiceRouteResponse: mocks.unavailableServiceRouteResponse,
}));

import { POST } from "@/app/(main)/api/images/upload-target/route";

const origin = "https://sunrise.example";
const glance = "https://glance.example";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const image = {
  id: "77c41749-f5eb-4bc7-a63a-1e57f402b40a",
  owner: "projecta",
  status: "queued",
  name: "Disk",
};
const metadata = { name: image.name, diskFormat: "raw" };

function prepare(
  body: unknown = { scope, mode: "create", metadata },
  headers?: HeadersInit,
) {
  return POST(
    new Request(`${origin}/api/images/upload-target`, {
      method: "POST",
      headers: headers ?? {
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
}

describe("Glance direct upload target", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("SUNRISE_DASHBOARD_URL", origin);
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: { projectToken: "fixture-token", scope },
    });
    mocks.getServiceEndpoint.mockResolvedValue(`${glance}/v2/`);
    mocks.createImageAction.mockResolvedValue({ ok: true, data: image });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("creates a queued image and returns only a non-cacheable upload target", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await prepare();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await response.json()).toEqual({
      ok: true,
      id: image.id,
      name: image.name,
      url: `${glance}/v2/images/${image.id}/file`,
      token: "fixture-token",
    });
    expect(mocks.getServiceEndpoint).toHaveBeenCalledWith(
      scope.regionId,
      "image",
      "glance",
      "fixture-token",
    );
    expect(mocks.createImageAction).toHaveBeenCalledWith(scope, metadata);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([undefined, "https://another.example"])(
    "rejects missing or untrusted Origin %s",
    async (other) => {
      const headers = {
        "Content-Type": "application/json",
        ...(other ? { Origin: other } : {}),
      };
      const response = await prepare(undefined, headers);
      expect(response.status).toBe(403);
      expect(mocks.guardMutationContext).not.toHaveBeenCalled();
    },
  );

  it("does not accept image bytes at the control-plane endpoint", async () => {
    const request = new Request(`${origin}/api/images/upload-target`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/octet-stream" },
      body: new Uint8Array([0, 1, 2]),
    });
    expect((await POST(request)).status).toBe(415);
    expect(request.bodyUsed).toBe(false);
  });

  it("fails closed when the project or region has changed", async () => {
    mocks.guardMutationContext.mockResolvedValue({
      ok: false,
      result: {
        error: {
          code: "context-changed",
          message: "The active project changed.",
        },
      },
    });
    expect((await prepare()).status).toBe(409);
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("does not prepare uploads where Image is disabled", async () => {
    mocks.unavailableServiceRouteResponse.mockReturnValue(
      new Response(null, { status: 404 }),
    );
    expect((await prepare()).status).toBe(404);
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    expect(mocks.createImageAction).not.toHaveBeenCalled();
  });

  it.each([
    null,
    "http://glance.example",
    "https://user:pass@glance.example",
    "https://glance.example?token=example",
    "https://glance.example/#fragment",
  ])(
    "does not create an image or issue credentials for a missing or invalid catalog endpoint: %s",
    async (catalogEndpoint) => {
      mocks.getServiceEndpoint.mockResolvedValue(catalogEndpoint);
      const response = await prepare();
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("token");
      expect(mocks.createImageAction).not.toHaveBeenCalled();
    },
  );

  it("checks the existing image on retry without following redirects or recreating it", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(image));
    const response = await prepare({ scope, mode: "retry", imageId: image.id });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      `${glance}/v2/images/${image.id}`,
      expect.objectContaining({
        redirect: "error",
        cache: "no-store",
        headers: { "X-Auth-Token": "fixture-token" },
      }),
    );
    expect(mocks.createImageAction).not.toHaveBeenCalled();
  });

  it.each([
    [{ owner: "project-b" }, 403],
    [{ status: "active" }, 409],
    [{ status: "saving" }, 409],
    [{ status: "killed" }, 409],
    [{ id: "77c41749-f5eb-4bc7-a63a-1e57f402b40b" }, 502],
  ])(
    "does not issue credentials when retry metadata is %j",
    async (changes, status) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        Response.json({ ...image, ...changes }),
      );
      const response = await prepare({
        scope,
        mode: "retry",
        imageId: image.id,
      });
      expect(response.status).toBe(status);
      expect(await response.json()).not.toHaveProperty("token");
    },
  );
});
