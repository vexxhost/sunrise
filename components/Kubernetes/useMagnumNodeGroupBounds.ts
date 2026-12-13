"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationScope } from "@/lib/mutations";
import { updateClusterNodeGroupAction } from "@/lib/openstack/magnum-actions";
import type { MagnumClusterNodeGroup } from "@/types/openstack";

export function useMagnumNodeGroupBounds() {
  const { registerOperation } = useOperations();

  return async (
    scope: MutationScope,
    clusterId: string,
    group: Pick<MagnumClusterNodeGroup, "uuid" | "name">,
    limits: { minNodeCount: number; maxNodeCount: number },
  ) => {
    const result = await updateClusterNodeGroupAction(scope, clusterId, group.uuid, limits);
    if (result.ok && result.scope.regionId) {
      const { nodeGroupId, ...target } = result.data;
      registerOperation({
        ...target,
        kind: "magnum-node-group-bounds",
        resourceId: nodeGroupId,
        name: group.name,
        scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
        requestId: result.requestId,
      });
    }
    return result;
  };
}
