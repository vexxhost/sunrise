import { describe, expect, it } from "vitest";
import type {
  Volume,
  VolumeAttachment,
  VolumeImageMetadata,
} from "@/types/openstack";
import { getServerImageId, getServerImageLookupTargets } from "./server-images";

const attachedVolumes = [{ id: "data-volume" }, { id: "root-volume" }];
const bootServer = {
  id: "our-server",
  image: "" as const,
  "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
  "os-extended-volumes:volumes_attached": attachedVolumes,
};

function volume(id: string, device: string, source?: string) {
  return {
    id,
    attachments: [
      { volume_id: id, server_id: bootServer.id, device } as VolumeAttachment,
    ],
    ...(source
      ? { volume_image_metadata: { image_id: source } as VolumeImageMetadata }
      : {}),
  } satisfies Pick<Volume, "id" | "attachments" | "volume_image_metadata">;
}

const volumesById = new Map([
  ["data-volume", volume("data-volume", "/dev/vdb", "wrong-source")],
  ["root-volume", volume("root-volume", "/dev/vda", "volume-source")],
]);

describe("instance image references", () => {
  it("prefers Nova's image ID over an attached volume's source image", () => {
    expect(
      getServerImageId(
        { ...bootServer, image: { id: "nova-image" } },
        volumesById,
      ),
    ).toBe("nova-image");
  });

  it("reads only the verified root volume even when a sourced data volume comes first", () => {
    expect(getServerImageId(bootServer, volumesById)).toBe("volume-source");
    const volumesWithoutRootSource = new Map(volumesById);
    volumesWithoutRootSource.set(
      "root-volume",
      volume("root-volume", "/dev/vda"),
    );
    expect(
      getServerImageId(bootServer, volumesWithoutRootSource),
    ).toBeUndefined();
  });

  it("returns no guessed image when root identity or details are unavailable", () => {
    expect(getServerImageId(bootServer, new Map())).toBeUndefined();
    expect(
      getServerImageId(
        { ...bootServer, "OS-EXT-SRV-ATTR:root_device_name": undefined },
        volumesById,
      ),
    ).toBeUndefined();
    expect(
      getServerImageId(
        { ...bootServer, "os-extended-volumes:volumes_attached": [] },
        volumesById,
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
