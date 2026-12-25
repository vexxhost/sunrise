export const NOVA_BOOT_IMAGE_PROPERTIES_MICROVERSION = "2.98";

export const bootImagePropertyLabels = {
  architecture: "Architecture",
  os_distro: "OS distribution",
  os_version: "OS version",
  hw_firmware_type: "Firmware",
  hw_machine_type: "Machine type",
  hw_disk_bus: "Disk bus",
} as const;

export type BootImageProperty = keyof typeof bootImagePropertyLabels;
export type BootImageProperties = Partial<Record<BootImageProperty, string>>;

export function readBootImageProperties(
  metadata: unknown,
): BootImageProperties {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }
  const record = metadata as Record<string, unknown>;
  const properties: BootImageProperties = {};
  for (const key of Object.keys(
    bootImagePropertyLabels,
  ) as BootImageProperty[]) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed && trimmed.length <= 255) properties[key] = trimmed;
  }
  return properties;
}
