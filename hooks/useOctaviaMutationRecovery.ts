"use client";

import { skipToken, useQuery } from "@tanstack/react-query";
import { getAppQueryClient } from "@/components/Providers/Client";
import type { MutationScope } from "@/lib/mutations";

type Recovery = { kind: "unconfirmed" | "stale"; message: string };

export function useOctaviaMutationRecovery(
  scope: MutationScope,
  resource: "listener" | "pool",
  loadBalancerId: string,
  action: "create" | "edit" | "delete",
  resourceId?: string,
) {
  const queryClient = getAppQueryClient();
  // Detail routes have separate caches; an unresolved write follows the resource.
  const key = [scope.regionId, scope.projectId, "octavia-component-recovery"];
  const identity = `${resource}:${loadBalancerId}:${action}:${resourceId ?? ""}`;
  const { data: recovery } = useQuery(
    {
      queryKey: key,
      queryFn: skipToken,
      select: (blocked: Record<string, Recovery>) => blocked[identity],
      gcTime: Infinity,
    },
    queryClient,
  );
  const setRecovery = (value: Recovery | null) =>
    queryClient.setQueryData<Record<string, Recovery>>(key, (current) => {
      const next = { ...current };
      if (value) next[identity] = value;
      else delete next[identity];
      return next;
    });
  return { recovery, setRecovery };
}
