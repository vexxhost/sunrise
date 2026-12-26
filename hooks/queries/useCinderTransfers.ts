import type { QueryClient } from "@tanstack/react-query";
import type { MutationScope } from "@/lib/mutations";

export function volumeTransfersKey({
  regionId,
  projectId,
}: {
  regionId?: string;
  projectId?: string;
}) {
  return [regionId, projectId, "volume-transfers"] as const;
}

export async function refreshCinderTransferQueries(
  queryClient: QueryClient,
  scope: MutationScope,
  volumeId: string,
) {
  const { regionId, projectId } = scope;
  await Promise.all(
    [
      volumeTransfersKey(scope),
      [regionId, projectId, "volume", volumeId],
      [regionId, projectId, "volumes"],
      [regionId, projectId, "nova-boot-volume", volumeId],
      [regionId, projectId, "nova-boot-volume-candidates"],
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}
