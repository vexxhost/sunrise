import { z } from "zod";
import { formatFlavorRam } from "./flavor";

type NovaImageCapacity = {
  size?: number | null;
  virtual_size?: number | null;
  min_disk?: number | null;
  min_ram?: number | null;
};

export type NovaImageSource =
  | "disk-snapshot"
  | "volume-snapshot"
  | "volume-mapping"
  | "metadata-only"
  | "invalid-mapping";

const blockDeviceMapping = z.array(z.record(z.string(), z.unknown()));
const snapshotId = z.uuid().toLowerCase();

function parseMapping(value: unknown) {
  if (value == null) return [];
  try {
    const parsed = blockDeviceMapping.safeParse(
      typeof value === "string" ? JSON.parse(value) : value,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function referencesVolume(entry: Record<string, unknown>) {
  return (
    entry.destination_type === "volume" ||
    entry.source_type === "snapshot" ||
    entry.source_type === "volume" ||
    Boolean(entry.snapshot_id || entry.volume_id)
  );
}

export function novaImageSource(image: {
  image_type?: unknown;
  size?: number | null;
  block_device_mapping?: unknown;
}): NovaImageSource | undefined {
  const isSnapshot = image.image_type === "snapshot";
  // Nova's Glance record for a volume-backed instance contains no disk bytes.
  if (isSnapshot && image.size === 0) return "volume-snapshot";
  const mapping = parseMapping(image.block_device_mapping);
  if (!mapping) return "invalid-mapping";
  if (mapping.some(referencesVolume)) {
    // Nova can omit image_type on the volume-backed createImage path.
    const snapshotMapping = mapping.some(
      (entry) => entry.source_type === "snapshot" || Boolean(entry.snapshot_id),
    );
    return isSnapshot || (image.size === 0 && snapshotMapping)
      ? "volume-snapshot"
      : "volume-mapping";
  }
  if (image.size === 0) return "metadata-only";
  return isSnapshot ? "disk-snapshot" : undefined;
}

export function novaDiskImageBlocker(source: NovaImageSource | undefined) {
  switch (source) {
    case "volume-snapshot":
      return "Restore from a Cinder volume snapshot instead.";
    case "volume-mapping":
      return "This image defines volumes and cannot be used as a disk image here.";
    case "metadata-only":
      return "This image contains no disk data.";
    case "invalid-mapping":
      return "This image's block device mapping could not be verified.";
    default:
      return null;
  }
}

export function novaImageDiskGiB(image: NovaImageCapacity | null) {
  return Math.max(
    image?.min_disk ?? 0,
    Math.ceil(Math.max(image?.size ?? 0, image?.virtual_size ?? 0) / 1024 ** 3),
  );
}

export function novaLaunchImageFlavorBlocker(
  image: NovaImageCapacity,
  flavor: { ram: number; disk: number },
  bootSource: "image" | "image-volume",
) {
  const requirements: string[] = [];
  const ram = image.min_ram ?? 0;
  if (flavor.ram < ram) requirements.push(`${formatFlavorRam(ram)} RAM`);
  // A zero-disk flavor uses the native image size if Nova policy permits it.
  if (bootSource === "image" && flavor.disk > 0) {
    const disk = novaImageDiskGiB(image);
    if (flavor.disk < disk) requirements.push(`${disk} GiB root disk`);
  }
  return requirements.length
    ? `Image requires at least ${requirements.join(" and ")}.`
    : null;
}

export function novaBootVolumeImageBlocker(
  image: NovaImageCapacity & {
    disk_format?: string | null;
  },
  volumeSize: number,
) {
  if (
    !(image.size && image.size > 0) ||
    (image.disk_format !== "raw" &&
      !(image.virtual_size && image.virtual_size > 0))
  ) {
    return "The image's disk size could not be verified for boot volume reimage.";
  }
  const required = novaImageDiskGiB(image);
  return required > volumeSize
    ? `The image requires ${required} GiB, but the boot volume is ${volumeSize} GiB.`
    : null;
}

export function soleNovaBootSnapshotId(value: unknown) {
  const mapping = parseMapping(value);
  if (!mapping) return null;
  const [root, ...others] = mapping.filter(referencesVolume);
  if (
    others.length ||
    root?.source_type !== "snapshot" ||
    root.destination_type !== "volume" ||
    root.boot_index !== 0 ||
    mapping.some(
      (entry) =>
        entry !== root &&
        (entry.destination_type !== "local" ||
          typeof entry.source_type !== "string" ||
          (entry.boot_index != null &&
            (typeof entry.boot_index !== "number" || entry.boot_index === 0))),
    )
  )
    return null;
  const id = snapshotId.safeParse(root.snapshot_id);
  return id.success ? id.data : null;
}
