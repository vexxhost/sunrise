import type { Server, Volume, VolumeAttachment } from "@/types/openstack";

export type ServerStorage = Pick<
  Server,
  | "id"
  | "image"
  | "OS-EXT-SRV-ATTR:root_device_name"
  | "os-extended-volumes:volumes_attached"
>;
export type VolumeRole = "root" | "data" | "unknown";

export function normalizeServerDeviceName(device: unknown): string | undefined {
  if (typeof device !== "string") return;
  const name = device.trim().replace(/^\/dev\//, "");
  if (
    /^[a-zA-Z][a-zA-Z0-9._-]*$/.test(name) &&
    !/^(?:none|null|unknown)$/i.test(name)
  ) {
    return name;
  }
}

export function identifyServerVolumes(
  server: ServerStorage,
  volumesById: ReadonlyMap<string, Pick<Volume, "id" | "attachments">>,
) {
  const rootDevice = normalizeServerDeviceName(
    server["OS-EXT-SRV-ATTR:root_device_name"],
  );
  const attachmentsById = new Map<string, VolumeAttachment>();
  const rootMatches = new Set<string>();

  for (const { id } of server["os-extended-volumes:volumes_attached"] ?? []) {
    const volume = volumesById.get(id);
    if (volume?.id !== id || !Array.isArray(volume.attachments)) continue;
    const attachments = volume.attachments.filter(
      (attachment) =>
        attachment?.server_id === server.id && attachment.volume_id === id,
    );
    if (
      rootDevice &&
      attachments.some(
        ({ device }) => normalizeServerDeviceName(device) === rootDevice,
      )
    ) {
      rootMatches.add(id);
    }
    if (attachments.length !== 1) continue;

    const [attachment] = attachments;
    attachmentsById.set(id, attachment);
  }

  const [candidate] = rootMatches;
  const rootVolumeId =
    rootMatches.size === 1 && attachmentsById.has(candidate)
      ? candidate
      : undefined;
  // An image reference and a known, different device can establish a data
  // volume even when the root lives on local storage.
  const imageBacked = Boolean(server.image && server.image.id);
  const canIdentifyData = Boolean(
    rootVolumeId || (imageBacked && rootMatches.size === 0),
  );
  const rolesById = new Map<string, VolumeRole>();
  for (const [id, attachment] of attachmentsById) {
    const device = normalizeServerDeviceName(attachment.device);
    rolesById.set(
      id,
      id === rootVolumeId
        ? "root"
        : rootDevice && device && device !== rootDevice && canIdentifyData
          ? "data"
          : "unknown",
    );
  }

  return { rootVolumeId, attachmentsById, rolesById };
}
