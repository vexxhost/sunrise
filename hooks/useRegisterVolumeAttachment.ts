"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { Volume } from "@/types/openstack";

export function useRegisterVolumeAttachment() {
  const { registerOperation } = useOperations();

  return (
    action: "attach" | "detach",
    volume: Pick<Volume, "id" | "name">,
    serverId: string,
    result: MutationResult<null>,
  ) => {
    if (!result.ok || !result.requestId || !result.scope.regionId) return;
    registerOperation({
      kind: "volume-attachment-change",
      action,
      resourceId: volume.id,
      name: volume.name?.trim() || volume.id,
      serverId,
      requestId: result.requestId,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
    });
  };
}
