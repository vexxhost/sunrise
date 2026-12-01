import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ file: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/openstack/designate-export-server", () => ({
  getDesignateZoneExportFile: mocks.file,
}));

import { OpenStackRequestError } from "@/lib/openstack/request";
import { GET } from "./route";

const params = { zoneId: "zone-id", exportId: "export-id" };
const url =
  "https://sunrise.example.test/api/dns/zones/zone-id/exports/export-id/file";

describe("DNS zone export download", () => {
  beforeEach(() => vi.resetAllMocks());

  it("streams a scoped file as a private plain text attachment", async () => {
    const text = "$ORIGIN example.test.\n";
    mocks.file.mockResolvedValue({
      body: new Response(text).body,
      filename: "example.test.zone",
    });
    const request = new Request(`${url}?project=project-id&region=RegionOne`);
    const response = await GET(request, { params: Promise.resolve(params) });
    expect(mocks.file).toHaveBeenCalledExactlyOnceWith(
      { projectId: "project-id", regionId: "RegionOne" },
      params.zoneId,
      params.exportId,
      request.signal,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="example.test.zone"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.text()).resolves.toBe(text);
  });

  it("requires the request scope before resolving any export", async () => {
    const response = await GET(new Request(url), {
      params: Promise.resolve(params),
    });
    expect(response.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it("keeps unavailable downloads private and does not expose upstream diagnostics", async () => {
    mocks.file.mockRejectedValue(
      new OpenStackRequestError(404, "Upstream diagnostic"),
    );
    const response = await GET(
      new Request(`${url}?project=project-id&region=RegionOne`),
      {
        params: Promise.resolve(params),
      },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.text()).resolves.toBe("");
  });
});
