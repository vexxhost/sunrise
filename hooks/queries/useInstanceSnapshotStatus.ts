import { queryOptions } from "@tanstack/react-query";
import type { OperationScope } from "@/lib/operation-messages";
import { getInstanceSnapshotStatusAction } from "@/lib/openstack/nova-instance-snapshot-actions";

export function instanceSnapshotStatusQueryOptions(
  scope: OperationScope,
  imageId: string | undefined,
  bootVolumeId: string | null,
) {
  return queryOptions({
    queryKey: [
      scope.regionId,
      scope.projectId,
      "instance-snapshot-status",
      imageId,
      bootVolumeId,
    ],
    queryFn: () => getInstanceSnapshotStatusAction(scope, imageId, bootVolumeId),
    enabled: Boolean(imageId),
    refetchOnWindowFocus: false,
    retry: false,
  });
}
