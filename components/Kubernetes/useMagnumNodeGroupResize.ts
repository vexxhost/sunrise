"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationScope } from "@/lib/mutations";
import { resizeClusterAction } from "@/lib/openstack/magnum-actions";
import type { MagnumClusterNodeGroup } from "@/types/openstack";

export function useMagnumNodeGroupResize() {
  const { registerOperation } = useOperations();

  return async (
    scope: MutationScope,
    clusterId: string,
    group: Pick<MagnumClusterNodeGroup, "uuid" | "name">,
    nodeCount: number,
  ) => {
    const result = await resizeClusterAction(scope, clusterId, { nodeGroupId: group.uuid, nodeCount });
    if (result.ok && result.scope.regionId) {
      const { nodeGroupId, ...target } = result.data;
      registerOperation({
        ...target,
        kind: "magnum-node-group-resize",
        resourceId: nodeGroupId,
        name: group.name,
        scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
        requestId: result.requestId,
      });
    }
    return result;
  };
}
