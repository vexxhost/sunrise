"use client";

import { useCallback, useEffect, useState } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import {
  createServerLifecycleReadback,
  isServerLifecycleReadbackPending,
  serverPollingIds,
  type ServerLifecycleAction,
  type ServerLifecycleReadback,
} from "@/lib/openstack/server-lifecycle";
import { collectTransitionUpdates } from "@/lib/openstack/transition-poll";
import type { Server } from "@/types/openstack";
import { serverQueryOptions } from "./useServers";

export const SERVER_STATUS_POLL_INTERVAL_MS = 5_000;

function combineServerStatus(results: readonly UseQueryResult<Server>[]) {
  return {
    ...collectTransitionUpdates(results),
    observations: new Map(
      results.flatMap(({ data, dataUpdatedAt, isError }) =>
        data && !isError
          ? [[data.id, { server: data, updatedAt: dataUpdatedAt }] as const]
          : [],
      ),
    ),
  };
}

export function useServerStatusPolling(
  regionId?: string,
  projectId?: string,
  transitioningIds: readonly string[] = [],
) {
  const [acceptedTargets, setAcceptedTargets] = useState(
    () => new Map<string, ServerLifecycleReadback>(),
  );
  const pollIds = serverPollingIds(transitioningIds, acceptedTargets.keys());
  const { observations, ...updates } = useQueries({
    queries: pollIds.map((id) => ({
      ...serverQueryOptions(regionId, projectId, id),
      refetchInterval: SERVER_STATUS_POLL_INTERVAL_MS,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
    combine: combineServerStatus,
  });

  useEffect(() => {
    if (!acceptedTargets.size) return;
    const now = Date.now();
    let deadline = Infinity;
    for (const [id, target] of acceptedTargets) {
      const observation = observations.get(id);
      const pending = isServerLifecycleReadbackPending(
        target,
        now,
        observation,
      );
      deadline = Math.min(deadline, pending ? target.expiresAt : now);
    }
    const timer = window.setTimeout(
      () => {
        const observedAt = Date.now();
        setAcceptedTargets((current) => {
          const remaining = new Map(current);
          for (const [id, target] of current) {
            if (
              !isServerLifecycleReadbackPending(
                target,
                observedAt,
                observations.get(id),
              )
            ) {
              remaining.delete(id);
            }
          }
          return remaining.size === current.size ? current : remaining;
        });
      },
      Math.max(0, deadline - now),
    );
    return () => window.clearTimeout(timer);
  }, [acceptedTargets, observations]);

  const trackAcceptedAction = useCallback(
    (action: ServerLifecycleAction | "delete", ids: readonly string[]) => {
      if (!regionId || !projectId || !ids.length) return;
      const target = createServerLifecycleReadback(action, Date.now());
      if (!target) return;
      setAcceptedTargets((current) => {
        const next = new Map(current);
        for (const id of ids) next.set(id, target);
        return next;
      });
    },
    [projectId, regionId, setAcceptedTargets],
  );

  return { ...updates, acceptedTargets, trackAcceptedAction };
}
