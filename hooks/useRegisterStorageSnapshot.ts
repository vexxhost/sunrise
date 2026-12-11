"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { StorageSnapshotOperationKind } from "@/lib/operation-messages";

export function useRegisterStorageSnapshot() {
  const { registerOperation } = useOperations();

  return (
    kind: StorageSnapshotOperationKind,
    sourceId: string,
    result: MutationResult<{ id: string; name?: string | null }>,
    name: string,
  ) => {
    if (!result.ok || !result.data?.id || !result.scope.regionId) return;
    registerOperation({
      kind,
      sourceId,
      resourceId: result.data.id,
      name: result.data.name?.trim() || name.trim(),
      requestId: result.requestId,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
    });
  };
}
