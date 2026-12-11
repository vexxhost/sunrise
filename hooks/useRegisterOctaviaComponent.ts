"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { OctaviaComponentTarget } from "@/lib/operation-messages";

export function useRegisterOctaviaComponent() {
  const { registerOperation } = useOperations();

  return (
    target: OctaviaComponentTarget,
    result: MutationResult<{ id: string } | null>,
    name: string,
  ) => {
    if (!result.ok || !result.data?.id || !result.scope.regionId) return;
    registerOperation({
      ...target,
      resourceId: result.data.id,
      name: name.trim() || result.data.id,
      requestId: result.requestId,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
    });
  };
}
