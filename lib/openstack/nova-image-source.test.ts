import { describe, expect, it } from "vitest";
import {
  novaDiskImageBlocker,
  novaImageDiskGiB,
  novaImageSource,
  novaLaunchImageFlavorBlocker,
  soleNovaBootSnapshotId,
} from "./nova-image-source";

const id = "573f12dc-d4e2-49e3-b48f-9f2ba6e5f3b2";
const root = {
  source_type: "snapshot",
  destination_type: "volume",
  boot_index: 0,
  snapshot_id: id,
};
const local = {
  source_type: "blank",
  destination_type: "local",
  boot_index: -1,
};

describe("Nova image sources", () => {
  it("keeps an image-backed snapshot and ordinary images with missing metadata usable", () => {
    expect(novaImageSource({ size: null })).toBeUndefined();
    expect(novaDiskImageBlocker(novaImageSource({ size: null }))).toBeNull();
    const snapshot = novaImageSource({
      image_type: "snapshot",
      size: 12,
      block_device_mapping: [local],
    });
    expect(snapshot).toBe("disk-snapshot");
    expect(novaDiskImageBlocker(snapshot)).toBeNull();
  });

  it("does not depend on Nova custom properties being visible to detect an empty snapshot", () => {
    expect(novaImageSource({ image_type: "snapshot", size: 0 })).toBe(
      "volume-snapshot",
    );
    expect(novaImageSource({ size: 0 })).toBe("metadata-only");
    expect(
      novaImageSource({
        size: 0,
        block_device_mapping: JSON.stringify([root]),
      }),
    ).toBe("volume-snapshot");
    expect(
      novaImageSource({ size: 0, block_device_mapping: [{ snapshot_id: id }] }),
    ).toBe("volume-snapshot");
  });

  it("blocks both modern and legacy mappings that can allocate or attach storage", () => {
    expect(
      novaImageSource({
        image_type: "snapshot",
        size: null,
        block_device_mapping: JSON.stringify([root]),
      }),
    ).toBe("volume-snapshot");
    expect(
      novaImageSource({ size: 12, block_device_mapping: [{ volume_id: id }] }),
    ).toBe("volume-mapping");
    expect(
      novaImageSource({
        size: 12,
        block_device_mapping: [
          { destination_type: "volume", source_type: "blank" },
        ],
      }),
    ).toBe("volume-mapping");
  });

  it.each(
    ["{", "123", "null", [null]].map((block_device_mapping) => ({
      block_device_mapping,
    })),
  )("fails closed on malformed mappings: %j", ({ block_device_mapping }) => {
    expect(novaImageSource({ size: 10, block_device_mapping })).toBe(
      "invalid-mapping",
    );
  });

  it("links exactly one verified boot snapshot, tolerating unrelated local disks", () => {
    expect(soleNovaBootSnapshotId(JSON.stringify([local, root]))).toBe(id);
    expect(
      soleNovaBootSnapshotId([root, { ...root, boot_index: -1 }]),
    ).toBeNull();
    expect(
      soleNovaBootSnapshotId([root, { ...local, boot_index: 0 }]),
    ).toBeNull();
    expect(
      soleNovaBootSnapshotId([root, { ...local, boot_index: "0" }]),
    ).toBeNull();
    expect(
      soleNovaBootSnapshotId([{ ...root, snapshot_id: "invalid" }]),
    ).toBeNull();
    expect(soleNovaBootSnapshotId([{ ...root, boot_index: -1 }])).toBeNull();
    expect(soleNovaBootSnapshotId("{" as const)).toBeNull();
  });
});

describe("Nova launch image capacity", () => {
  const gib = 1024 ** 3;

  it.each([
    [{ size: 10 * gib }, 10],
    [{ size: gib / 2, virtual_size: 4 * gib + 1 }, 5],
    [{ size: 10 * gib, virtual_size: 10 * gib, min_disk: 12 }, 12],
    [{ size: null, virtual_size: null, min_disk: null }, 0],
  ])(
    "uses the largest known disk requirement, rounded up (%j)",
    (image, minimum) => {
      expect(novaImageDiskGiB(image)).toBe(minimum);
    },
  );

  it("checks flavor RAM and root disk for a local image", () => {
    const image = { size: 10 * gib, min_ram: 2048 };
    expect(
      novaLaunchImageFlavorBlocker(image, { disk: 1, ram: 512 }, "image"),
    ).toBe("Image requires at least 2 GiB RAM and 10 GiB root disk.");
    expect(
      novaLaunchImageFlavorBlocker(image, { disk: 10, ram: 2048 }, "image"),
    ).toBeNull();
  });

  it("does not apply the root disk requirement to a volume-backed or zero-disk flavor", () => {
    const image = { min_disk: 10, min_ram: 2048 };
    expect(
      novaLaunchImageFlavorBlocker(
        image,
        { disk: 1, ram: 2048 },
        "image-volume",
      ),
    ).toBeNull();
    expect(
      novaLaunchImageFlavorBlocker(
        image,
        { disk: 1, ram: 512 },
        "image-volume",
      ),
    ).toBe("Image requires at least 2 GiB RAM.");
    expect(
      novaLaunchImageFlavorBlocker(image, { disk: 0, ram: 2048 }, "image"),
    ).toBeNull();
  });
});
