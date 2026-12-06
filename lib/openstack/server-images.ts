import type { Volume } from "@/types/openstack";
import { identifyServerVolumes, type ServerStorage } from "./server-volumes";

export function getServerImageId(
  server: ServerStorage,
  volumesById: ReadonlyMap<
    string,
    Pick<Volume, "id" | "attachments" | "volume_image_metadata">
  >,
) {
  if (server.image && server.image.id) return server.image.id;

  const { rootVolumeId } = identifyServerVolumes(server, volumesById);
  return rootVolumeId
    ? volumesById.get(rootVolumeId)?.volume_image_metadata?.image_id
    : undefined;
}

export function getServerImageLookupTargets(
  imageIdsByServer: ReadonlyMap<string, string>,
  imagesInList: ReadonlyMap<string, unknown>,
  visibleServerIds: ReadonlySet<string>,
) {
  // Keep observing previously loaded image details for sorting and filtering,
  // but only start lookups for images referenced by the current page.
  const targets = new Map<string, boolean>();
  for (const [serverId, imageId] of imageIdsByServer) {
    if (imagesInList.has(imageId)) continue;
    targets.set(
      imageId,
      visibleServerIds.has(serverId) || targets.get(imageId) === true,
    );
  }
  return [...targets].map(([imageId, visible]) => ({ imageId, visible }));
}
