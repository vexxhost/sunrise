"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { StorageSnapshotDeleteKind } from "@/lib/operation-messages";

export function useStorageSnapshotDeletion(kind: StorageSnapshotDeleteKind) {
  const { registerOperation } = useOperations();
  return (
    result: MutationResult<unknown>,
    snapshot: { id: string; sourceId: string; name?: string | null },
  ) => {
    if (!result.ok || !result.scope.regionId || !snapshot.sourceId) return;
    registerOperation({
      kind, resourceId: snapshot.id, sourceId: snapshot.sourceId, name: snapshot.name || snapshot.id,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
      requestId: result.requestId,
    });
  };
}
