import type { Server } from "@/types/openstack";

export function getServerImageId(
  server: Pick<Server, "image" | "os-extended-volumes:volumes_attached">,
  volumeImageIds: ReadonlyMap<string, string>,
) {
  if (server.image && server.image.id) return server.image.id;

  const firstVolumeId = server["os-extended-volumes:volumes_attached"]?.[0]?.id;
  return firstVolumeId ? volumeImageIds.get(firstVolumeId) : undefined;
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
