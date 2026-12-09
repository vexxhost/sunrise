import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guardMutationContext: vi.fn(),
  getServiceEndpoint: vi.fn(),
  unavailableServiceRouteResponse: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.getServiceEndpoint,
}));
vi.mock("@/lib/service-route-guard", () => ({
  unavailableServiceRouteResponse: mocks.unavailableServiceRouteResponse,
}));

import { GET, HEAD } from "@/app/(main)/compute/images/[id]/download/route";
import {
  glanceImageDownloadHref,
  imageDownloadDisposition,
} from "./glance-image-download";

const image = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Test disk.qcow2",
  disk_format: "qcow2",
  size: 3,
  status: "active",
  owner: "another-project",
  visibility: "shared",
};
const scope = { projectId: "project-a", regionId: "RegionOne" };
const href = glanceImageDownloadHref(image.id, scope.projectId, scope.regionId);
const params = (id = image.id) => ({ params: Promise.resolve({ id }) });

describe("Glance download", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    mocks.guardMutationContext.mockResolvedValue({
      ok: true, context: { projectToken: "project-token", scope },
    });
    mocks.getServiceEndpoint.mockResolvedValue("https://glance.example/v2");
    mocks.unavailableServiceRouteResponse.mockReturnValue(null);
  });

  it("streams a Glance-authorized image with a download filename, but no upstream cookies or content type", async () => {
    let finish!: () => void;
    const data = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1));
        finish = () => {
          controller.enqueue(Uint8Array.of(2, 3));
          controller.close();
        };
      },
    }), {
      headers: {
        "Content-Length": "3",
        "Content-Type": "text/html",
        "Content-Disposition": 'inline; filename="upstream.txt"',
        "Set-Cookie": "upstream=not-for-Sunrise",
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(image))
      .mockResolvedValueOnce(data);
    const request = new Request(`http://localhost${href}`);
    const response = await GET(request, params());
    expect(mocks.guardMutationContext).toHaveBeenCalledWith(scope);
    expect(mocks.getServiceEndpoint).toHaveBeenCalledWith("RegionOne", "image", "glance", "project-token");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://glance.example/v2/images/${image.id}`,
      `https://glance.example/v2/images/${image.id}/file`,
    ]);
    expect(fetchMock).toHaveBeenLastCalledWith(expect.any(String), {
      headers: { "X-Auth-Token": "project-token", "Accept-Encoding": "identity" },
      cache: "no-store",
      redirect: "error",
      signal: request.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      "attachment; filename=\"Test disk.qcow2\"; filename*=UTF-8''Test%20disk.qcow2",
    );
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const reader = response.body!.getReader();
    expect(await reader.read()).toEqual({ value: Uint8Array.of(1), done: false });
    finish();
    expect(await reader.read()).toEqual({ value: Uint8Array.of(2, 3), done: false });
    expect((await reader.read()).done).toBe(true);
  });

  it("returns a readable denial when metadata is readable but Glance denies the file", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(image))
      .mockResolvedValueOnce(new Response("internal backend details", { status: 403 }));
    const response = await GET(new Request(`http://localhost${href}`), params());
    expect(response.status).toBe(403);
    expect(response.headers.has("content-disposition")).toBe(false);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toMatch(/^Glance did not allow/);
  });

  it.each([
    ["authentication-required", 401],
    ["context-changed", 409],
  ])("rejects %s without contacting Glance", async (code, status) => {
    mocks.guardMutationContext.mockResolvedValue({ ok: false, result: { error: { code, message: "Invalid scope." } } });
    expect((await GET(new Request(`http://localhost${href}`), params())).status).toBe(status);
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("rejects an invalid image ID or missing scope before opening a stream", async () => {
    expect((await GET(new Request(`http://localhost${href}`), params("not-a-uuid"))).status).toBe(400);
    expect((await GET(new Request("http://localhost/download"), params())).status).toBe(400);
    expect(mocks.guardMutationContext).not.toHaveBeenCalled();
  });

  it.each([
    [{ size: 0 }, 409],
    [{ status: "deactivated" }, 409],
    [{ id: "00000000-0000-4000-8000-000000000002" }, 502],
  ])("does not fetch data if the fresh metadata is not eligible: %o", async (patch, status) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ ...image, ...patch }));
    expect((await GET(new Request(`http://localhost${href}`), params())).status).toBe(status);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not expose a compressed upstream length or payload metadata as download headers", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(image))
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3), {
        headers: { "Content-Encoding": "gzip", "Content-Length": "1000" },
      }));
    const response = await GET(new Request(`http://localhost${href}`), params());
    expect(response.headers.has("content-length")).toBe(false);
    expect(response.headers.has("content-encoding")).toBe(false);
    await response.body?.cancel();
  });

  it("does not stream a file when the deployment disables Glance", async () => {
    mocks.unavailableServiceRouteResponse.mockReturnValue(new Response(null, { status: 404 }));
    expect((await GET(new Request(`http://localhost${href}`), params())).status).toBe(404);
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("does not start a full upstream download to answer HEAD", () => {
    expect(HEAD().status).toBe(405);
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("sanitizes path and control characters and preserves Unicode in the encoded filename", () => {
    const disposition = imageDownloadDisposition({
      ...image,
      name: "../t\u00e9st\\bad\"\ncopy",
    });
    expect(disposition).toContain('filename="_t_st_bad__copy.qcow2"');
    expect(disposition).toContain("filename*=UTF-8''_t%C3%A9st_bad__copy.qcow2");
  });

  it("uses a stable fallback for a missing name or format", () => {
    expect(imageDownloadDisposition({ id: image.id })).toContain(`filename="image-${image.id}.img"`);
  });
});
