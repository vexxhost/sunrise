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

import {
  getGlanceImageChoice,
  listGlanceImageChoices,
} from "./glance-image-picker-actions";
import { OpenStackRequestError } from "./request";

const scope = {
  projectId: "11111111222243338444555555555555",
  regionId: "RegionOne",
};
const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const image = (number: number, name: string) => ({
  id: id(number),
  name,
  status: "active",
  visibility: "public",
  size: 12,
  virtual_size: 24,
  min_disk: 1,
  min_ram: 512,
});
const next = (number: number) => `/v2/images?marker=${id(number)}`;

describe("Glance image picker reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue(scope);
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
  });

  it("loads one browse page and reconstructs the next request on the same scoped service", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        images: [image(1, "Ubuntu")],
        next: `https://alternate.invalid${next(1)}&visibility=all`,
      })
      .mockResolvedValueOnce({ images: [image(2, "cirros")] });
    const first = await listGlanceImageChoices(scope, "");
    expect(first).toMatchObject({
      images: [{ id: id(1), name: "Ubuntu" }],
      nextMarker: id(1),
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    expect(
      await listGlanceImageChoices(scope, "", first.nextMarker),
    ).toMatchObject({ images: [{ id: id(2) }], nextMarker: null });
    const request = mocks.openstackRequest.mock.calls[1][0];
    const url = new URL(request.path, "https://glance.invalid");
    expect(request).toMatchObject({
      regionId: scope.regionId,
      serviceName: "glance",
      serviceType: "image",
      errorMode: "throw",
    });
    expect(url.origin).toBe("https://glance.invalid");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      marker: id(1),
      limit: "25",
      sort: "created_at:desc,id:desc",
      status: "active",
    });
  });

  it("matches partial names literally and case-insensitively with a bounded continuation", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [image(1, "Ubuntu")], next: next(1) })
      .mockResolvedValueOnce({
        images: [
          {
            ...image(2, "Cirros [test]"),
            os_distro: "cirros",
            unused_property: "omit",
          },
          { ...image(3, "Cirros [test] hidden"), os_hidden: true },
          { ...image(4, "Cirros [test] queued"), status: "queued" },
          { ...image(5, "Cirros [test] kernel"), container_format: "aki" },
          image(6, "Cirros test without brackets"),
        ],
        next: next(6),
      });
    const result = await listGlanceImageChoices(scope, " [TeSt] ");
    expect(result).toEqual({
      images: [
        {
          id: id(2),
          name: "Cirros [test]",
          size: 12,
          virtual_size: 24,
          min_disk: 1,
          min_ram: 512,
          visibility: "public",
          os_distro: "cirros",
        },
      ],
      nextMarker: id(6),
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
    expect(mocks.openstackRequest.mock.calls[0][0].path).not.toContain("name=");
  });

  it("looks up a full UUID directly and distinguishes not found from denied", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(image(7, "cirros"))
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    expect(await listGlanceImageChoices(scope, id(7))).toMatchObject({
      images: [{ id: id(7), min_ram: 512 }],
      nextMarker: null,
    });
    expect(mocks.openstackRequest.mock.calls[0][0].path).toBe(
      `/v2/images/${id(7)}`,
    );
    await expect(getGlanceImageChoice(scope, id(7))).resolves.toBeNull();
    await expect(getGlanceImageChoice(scope, id(7))).rejects.toMatchObject({
      status: 403,
    });
  });

  it("keeps ownership from Glance for same-named images and direct UUID lookups", async () => {
    const shared = {
      ...image(12, "cirros"),
      visibility: "shared",
      owner: scope.projectId,
    };
    const ownerless = { ...image(13, "cirros"), owner: null };
    const malformed = { ...image(14, "cirros"), owner: 123 };
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [shared, ownerless, malformed] })
      .mockResolvedValueOnce(shared);
    const page = await listGlanceImageChoices(scope, "cirros");
    expect(page.images.map(({ id, owner }) => [id, owner])).toEqual([
      [id(12), scope.projectId],
      [id(13), null],
      [id(14), undefined],
    ]);
    await expect(getGlanceImageChoice(scope, id(12))).resolves.toEqual(
      page.images[0],
    );
  });

  it("does not offer a hidden or deactivated image through its direct UUID", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ ...image(8, "Hidden"), os_hidden: true })
      .mockResolvedValueOnce({
        ...image(9, "Deactivated"),
        status: "deactivated",
      });
    await expect(listGlanceImageChoices(scope, id(8))).resolves.toEqual({
      images: [],
      nextMarker: null,
    });
    await expect(getGlanceImageChoice(scope, id(9))).resolves.toBeNull();
  });

  it("classifies Nova snapshots alike on browse and UUID lookup without returning raw mappings", async () => {
    const volumeSnapshot = {
      ...image(10, "volume-based"),
      size: 0,
      block_device_mapping: JSON.stringify([
        {
          source_type: "snapshot",
          destination_type: "volume",
          snapshot_id: id(12),
        },
      ]),
    };
    const diskSnapshot = {
      ...image(11, "image-based"),
      image_type: "snapshot",
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [volumeSnapshot, diskSnapshot] })
      .mockResolvedValueOnce(volumeSnapshot);
    const page = await listGlanceImageChoices(scope, "");
    expect(page.images.map(({ source }) => source)).toEqual([
      "volume-snapshot",
      "disk-snapshot",
    ]);
    expect(page.images[0]).not.toHaveProperty("block_device_mapping");
    await expect(getGlanceImageChoice(scope, id(10))).resolves.toEqual(
      page.images[0],
    );
  });

  it("rejects malformed or repeated cursors and prevents a cross-scope lookup", async () => {
    await expect(
      listGlanceImageChoices({ ...scope, regionId: "RegionTwo" }, ""),
    ).rejects.toThrow("active project and region");
    await expect(
      listGlanceImageChoices(scope, "", "bad marker"),
    ).rejects.toThrow();
    await expect(
      getGlanceImageChoice({ ...scope, projectId: "other" }, id(2)),
    ).rejects.toThrow("active project and region");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [image(1, "Ubuntu")], next: next(2) })
      .mockResolvedValueOnce({ images: [image(1, "Ubuntu")], next: next(1) });
    await expect(listGlanceImageChoices(scope, "")).rejects.toThrow(
      "pagination link",
    );
    await expect(listGlanceImageChoices(scope, "", id(1))).rejects.toThrow(
      "Repeated",
    );
  });
});
