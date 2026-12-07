import { useQueries } from "@tanstack/react-query";
import { volumeQueryOptions } from "@/hooks/queries/useVolumes";
import { identifyServerVolumes } from "@/lib/openstack/server-volumes";
import { isVolumeTransitioning } from "@/lib/openstack/storage-lifecycle";
import type { Server, Volume } from "@/types/openstack";

const TRANSITION_REFETCH_INTERVAL_MS = 5_000;
type TrackedAttachment =
  Server["os-extended-volumes:volumes_attached"][number] & {
    sunrise_detaching?: boolean;
  };

export function useInstanceVolumeReads(
  server: Server,
  regionId?: string,
  projectId?: string,
) {
  const attachments: TrackedAttachment[] =
    server["os-extended-volumes:volumes_attached"] ?? [];
  const canRead = Boolean(regionId && projectId);
  const queries = useQueries({
    queries: attachments.map((attachment) => ({
      ...volumeQueryOptions(regionId, projectId, attachment.id),
      enabled: canRead,
      retry: false,
      refetchInterval: ({ state }: { state: { data?: Volume } }) =>
        attachment.sunrise_detaching ||
        (state.data && isVolumeTransitioning(state.data))
          ? TRANSITION_REFETCH_INTERVAL_MS
          : false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
  });

  const volumesById = new Map<string, Volume>();
  const volumeReads = attachments.map((attachment, index) => {
    const query = queries[index];
    const volume =
      canRead &&
      query.isSuccess &&
      query.data?.id === attachment.id &&
      Array.isArray(query.data.attachments) &&
      typeof query.data.status === "string"
        ? query.data
        : undefined;
    if (volume) volumesById.set(volume.id, volume);
    return { attachment, query, volume };
  });
  const roles = identifyServerVolumes(server, volumesById);
  return {
    ...roles,
    volumeReads,
    rootVolumeImage: roles.rootVolumeId
      ? volumesById.get(roles.rootVolumeId)?.volume_image_metadata
      : undefined,
  };
}
