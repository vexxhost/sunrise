"use client";

import type { MutationResult } from "@/lib/mutations";
import { useOperations } from "./OperationsProvider";

export type AcceptedInterfaceChange = {
  portId: string;
  result: Extract<MutationResult<unknown>, { ok: true }>;
};

export function useInstanceInterfaceOperation() {
  const { registerOperation } = useOperations();
  return (
    action: "attach" | "detach",
    serverId: string,
    changes: AcceptedInterfaceChange[],
    name: string,
  ) => {
    const first = changes[0]?.result;
    if (!first?.scope.regionId) return;
    const ports = changes.flatMap(({ portId, result }) =>
      result.requestId && result.scope.regionId === first.scope.regionId &&
      result.scope.projectId === first.scope.projectId
        ? [{ portId, requestId: result.requestId }] : [],
    );
    if (ports.length !== changes.length) return;
    registerOperation({
      kind: "instance-interface-change",
      action,
      resourceId: serverId,
      ports,
      name,
      requestId: first.requestId,
      scope: { projectId: first.scope.projectId, regionId: first.scope.regionId },
    });
  };
}
