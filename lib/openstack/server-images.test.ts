import { describe, expect, it } from "vitest";
import { getServerImageId, getServerImageLookupTargets } from "./server-images";

const attachedVolumes = [{ id: "root-volume" }];
const volumeImageIds = new Map([["root-volume", "volume-source"]]);

describe("instance image references", () => {
  it("prefers Nova's image ID over an attached volume's source image", () => {
    expect(
      getServerImageId(
        {
          image: { id: "nova-image" },
          "os-extended-volumes:volumes_attached": attachedVolumes,
        },
        volumeImageIds,
      ),
    ).toBe("nova-image");
  });

  it("preserves boot-volume metadata and returns no reference if none exists", () => {
    const server = {
      image: "" as const,
      "os-extended-volumes:volumes_attached": attachedVolumes,
    };
    expect(getServerImageId(server, volumeImageIds)).toBe("volume-source");
    expect(getServerImageId(server, new Map())).toBeUndefined();
    expect(
      getServerImageId(
        { ...server, "os-extended-volumes:volumes_attached": [] },
        volumeImageIds,
      ),
    ).toBeUndefined();
  });
});

describe("instance image detail lookups", () => {
  it("deduplicates missing IDs, excludes list hits, and only enables visible references", () => {
    const requests = getServerImageLookupTargets(
      new Map([
        ["off-page-shared", "shared-image"],
        ["visible-shared", "shared-image"],
        ["another-off-page-shared", "shared-image"],
        ["visible-catalog", "catalog-image"],
        ["off-page", "off-page-image"],
      ]),
      new Map([["catalog-image", {}]]),
      new Set(["visible-shared", "visible-catalog"]),
    );
    expect(requests).toEqual([
      { imageId: "shared-image", visible: true },
      { imageId: "off-page-image", visible: false },
    ]);
  });

  it("does not start any lookups before the table reports its first page", () => {
    expect(
      getServerImageLookupTargets(
        new Map([["server", "image"]]),
        new Map(),
        new Set(),
      ),
    ).toEqual([{ imageId: "image", visible: false }]);
  });
});
