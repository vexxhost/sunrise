"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { OctaviaComponentOperationKind } from "@/lib/operation-messages";

export function useRegisterOctaviaComponent() {
  const { registerOperation } = useOperations();

  return (
    kind: OctaviaComponentOperationKind,
    loadBalancerId: string,
    result: MutationResult<{ id: string } | null>,
    name: string,
  ) => {
    if (!result.ok || !result.data?.id || !result.scope.regionId) return;
    registerOperation({
      kind,
      loadBalancerId,
      resourceId: result.data.id,
      name: name.trim() || result.data.id,
      requestId: result.requestId,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
    });
  };
}
