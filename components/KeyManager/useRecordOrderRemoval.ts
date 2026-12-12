"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useOperations } from "@/components/operations/OperationsProvider";
import { globalSearchIndexKey } from "@/lib/global-search";
import {
  mutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";

type OrderRemovalResult = MutationResult<{ orderId: string }>;
type OrderRemoval = Extract<OrderRemovalResult, { ok: true }>;

export async function deleteOrder(
  scope: MutationScope,
  id: string,
): Promise<OrderRemovalResult> {
  const fallback =
    "Could not confirm order deletion. Refresh the orders list before retrying.";
  try {
    const response = await fetch(`/api/key-manager/orders/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      redirect: "error",
      body: JSON.stringify({ scope }),
    });
    const result = (await response.json()) as OrderRemovalResult | { error: string };
    if ("ok" in result) {
      if (!result.ok && !response.ok) return result;
      if (result.ok && response.ok && result.data?.orderId === id.toLowerCase()) {
        return result;
      }
    }
    return mutationFailure({
      code: "invalid-response",
      message: "error" in result && typeof result.error === "string"
        ? result.error
        : fallback,
      retryable: false,
    }, scope);
  } catch {
    return mutationFailure({
      code: "network-error",
      message: fallback,
      retryable: true,
    }, scope);
  }
}

export function useRecordOrderRemoval() {
  const { registerOperation } = useOperations();
  const queryClient = useQueryClient();

  return ({ data, scope: { projectId, regionId }, requestId }: OrderRemoval, name: string) => {
    if (!regionId) return false;
    registerOperation({
      kind: "barbican-order-delete",
      resourceId: data.orderId,
      name,
      scope: { projectId, regionId },
      requestId,
    });
    void queryClient.invalidateQueries({ queryKey: globalSearchIndexKey(regionId, projectId), exact: true });
    return true;
  };
}
