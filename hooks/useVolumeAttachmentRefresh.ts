"use client";

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationScope } from "@/lib/mutations";
import { novaActivityKeys } from "@/lib/openstack/nova-activity";

type AttachmentView =
  { kind: "server" | "volume"; id: string } | { kind: "volumes"; id?: never };

export function useVolumeAttachmentRefresh(
  { regionId, projectId }: Partial<MutationScope>,
  { kind, id }: AttachmentView,
) {
  const { messages } = useOperations();
  const queryClient = useQueryClient();
  const pending = useRef(new Set<string>());

  useEffect(() => {
    // The operation observer uses the app cache; detail pages have their own hydrated cache.
    const previous = pending.current;
    pending.current = new Set();
    if (!regionId || !projectId) return;
    let settled = false;
    for (const entry of messages) {
      if (
        entry.kind !== "volume-attachment-change" ||
        entry.scope.regionId !== regionId ||
        entry.scope.projectId !== projectId ||
        (kind === "server" && entry.serverId !== id) ||
        (kind === "volume" && entry.resourceId !== id)
      )
        continue;
      if (entry.state === "pending") pending.current.add(entry.key);
      else if (
        previous.has(entry.key) &&
        (entry.state === "succeeded" || entry.state === "failed")
      )
        settled = true;
    }
    if (!settled) return;

    const queryKey = id
      ? [regionId, projectId, kind, id]
      : [regionId, projectId, kind];
    void queryClient.invalidateQueries({ queryKey });
    if (kind === "server") {
      void queryClient.invalidateQueries({
        queryKey: novaActivityKeys(regionId, projectId, id).all,
      });
    }
  }, [id, kind, messages, projectId, queryClient, regionId]);
}
