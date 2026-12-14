"use client";

import { skipToken, useQuery } from "@tanstack/react-query";
import { getAppQueryClient } from "@/components/Providers/Client";
import type { MutationScope } from "@/lib/mutations";

export type OctaviaMutationRecovery = {
  kind: "unconfirmed" | "stale";
  message: string;
};

export function useOctaviaMutationRecovery(
  scope: MutationScope,
  resource:
    "listener" | "pool" | "member" | "health-monitor" | "l7-policy" | "l7-rule",
  loadBalancerId: string,
  action: "create" | "edit" | "delete",
  resourceId?: string,
  parentId?: string,
) {
  const queryClient = getAppQueryClient();
  // Detail routes have separate caches; an unresolved write follows the resource.
  const key = [scope.regionId, scope.projectId, "octavia-component-recovery"];
  const identity = `${resource}:${loadBalancerId}:${parentId ?? ""}:${action}:${resourceId ?? ""}`;
  const { data: recovery } = useQuery(
    {
      queryKey: key,
      queryFn: skipToken,
      select: (blocked: Record<string, OctaviaMutationRecovery>) =>
        blocked[identity],
      gcTime: Infinity,
    },
    queryClient,
  );
  const setRecovery = (value: OctaviaMutationRecovery | null) =>
    queryClient.setQueryData<Record<string, OctaviaMutationRecovery>>(
      key,
      (current) => {
        const next = { ...current };
        if (value) next[identity] = value;
        else delete next[identity];
        return next;
      },
    );
  return { recovery, setRecovery };
}
