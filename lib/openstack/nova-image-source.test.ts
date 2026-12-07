import { describe, expect, it } from "vitest";
import {
  novaDiskImageBlocker,
  novaImageSource,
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
