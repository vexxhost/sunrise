import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.getSession,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import { listGlanceImageCatalogPage } from "./glance-image-catalog-actions";
import { appendGlanceImageCatalogPage } from "./glance-image-catalog";

const scope = {
  projectId: "11111111222243338444555555555555",
  regionId: "RegionOne",
};
const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const image = (number: number, name: string, tags?: string[]) => ({
  id: id(number),
  name,
  status: "active",
  tags,
});
const next = (number: number) => `/v2/images?marker=${id(number)}`;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(scope);
  mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
});

describe("Images catalog reads", () => {
  it("loads a later image without OS metadata and never follows external pagination URLs", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        images: [image(1, "Ubuntu")],
        next: `https://alternate.invalid${next(1)}&visibility=all`,
      })
      .mockResolvedValueOnce({ images: [image(2, "cirros")] });
    const first = await listGlanceImageCatalogPage(scope);
    const second = await listGlanceImageCatalogPage(
      scope,
      undefined,
      first.nextMarker,
    );
    expect(second).toEqual({ images: [image(2, "cirros")], nextMarker: null });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith({
      regionId: scope.regionId,
      serviceType: "image",
      serviceName: "glance",
      path: `/v2/images?limit=50&sort=created_at%3Adesc%2Cid%3Adesc&marker=${id(1)}`,
      errorMode: "throw",
    });
  });

  it("retains the raw marker when the local tag check filters out the last row", async () => {
    const filter = { tags: ["env:test", "image:linux"] };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        images: [
          image(1, "Matching", filter.tags),
          image(2, "Not matching", ["env:test"]),
        ],
        next: next(2),
      })
      .mockResolvedValueOnce({ images: [] });
    const first = await listGlanceImageCatalogPage(scope, filter);
    expect(first).toEqual({
      images: [image(1, "Matching", filter.tags)],
      nextMarker: id(2),
    });
    await listGlanceImageCatalogPage(scope, filter, first.nextMarker);
    const url = new URL(
      mocks.openstackRequest.mock.lastCall![0].path,
      "https://glance.invalid",
    );
    expect(url.searchParams.getAll("tag")).toEqual(filter.tags);
    expect(url.searchParams.get("marker")).toBe(id(2));
  });

  it.each([
    next(4),
    `/v2/images?marker=${id(1)}&marker=${id(1)}`,
    `/v2/images/${id(1)}?marker=${id(1)}`,
  ])("rejects malformed or unexpected continuation %s", async (link) => {
    mocks.openstackRequest.mockResolvedValue({
      images: [image(1, "Ubuntu")],
      next: link,
    });
    await expect(listGlanceImageCatalogPage(scope)).rejects.toThrow(
      "Invalid Glance image pagination link",
    );
  });

  it("rejects replaying the input marker", async () => {
    mocks.openstackRequest.mockResolvedValue({
      images: [image(1, "Ubuntu")],
      next: next(1),
    });
    await expect(
      listGlanceImageCatalogPage(scope, undefined, id(1)),
    ).rejects.toThrow("Repeated Glance image pagination marker");
  });

  it("does not read images after the scope changes", async () => {
    mocks.getSession.mockResolvedValue({
      ...scope,
      projectId: "another-project",
    });
    await expect(
      listGlanceImageCatalogPage(scope, undefined, id(1)),
    ).rejects.toThrow("active project and region");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("only appends fresh unique rows without overwriting updates from the first page", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [image(1, "Current")], next: next(1) })
      .mockResolvedValueOnce({
        images: [image(1, "Old"), image(2, "cirros"), image(2, "Duplicate")],
      });
    const catalog = {
      ...(await listGlanceImageCatalogPage(scope)),
      generation: "first",
      loadedMarkers: [],
    };
    const page = await listGlanceImageCatalogPage(scope, undefined, id(1));
    expect(
      appendGlanceImageCatalogPage(
        { ...catalog, generation: "refreshed" },
        { generation: "first", marker: id(1) },
        page,
      )?.images,
    ).toEqual(catalog.images);
    expect(
      appendGlanceImageCatalogPage(
        catalog,
        { generation: "first", marker: id(1) },
        page,
      ),
    ).toMatchObject({
      images: [image(1, "Current"), image(2, "cirros")],
      nextMarker: null,
      loadedMarkers: [id(1)],
    });
  });
});
