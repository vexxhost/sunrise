"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listCinderVolumeSnapshotPage } from "@/lib/openstack/cinder-volume-snapshot-actions";
import { isSnapshotTransitioning } from "@/lib/openstack/storage-lifecycle";

type Scope = { regionId?: string; projectId?: string };

export function volumeSnapshotPageKey({ regionId, projectId }: Scope, volumeId: string) {
  return [regionId, projectId, "snapshots", "volume", volumeId] as const;
}

export function useVolumeSnapshotPage(scope: Scope, volumeId: string) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const enabled = Boolean(scope.regionId && scope.projectId);
  const query = useQuery({
    queryKey: [...volumeSnapshotPageKey(scope, volumeId), cursor],
    queryFn: () => listCinderVolumeSnapshotPage(scope, volumeId, cursor),
    refetchInterval: ({ state }) =>
      state.data?.ok && state.data.data.snapshots.some(isSnapshotTransitioning)
        ? 5_000 : false,
    enabled,
    retry: false,
  });
  const page = !query.isError && query.data?.ok ? query.data.data : null;
  const error = !enabled
    ? "Select a project and region to view snapshots."
    : query.isError
      ? "Could not load volume snapshots."
      : query.data && !query.data.ok ? query.data.error.message : null;
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));
  const canNext = Boolean(next && !cyclic && !query.isFetching);

  return {
    page, error, cyclic, cursor, canNext,
    pageNumber: history.length + 1,
    hasNavigation: Boolean(next || cursor),
    loading: enabled && query.isPending,
    isFetching: query.isFetching,
    refresh: () => void query.refetch(),
    previousPage: () => setHistory((previous) => previous.slice(0, -1)),
    nextPage: () => {
      if (canNext && next)
        setHistory((previous) => previous.includes(next) ? previous : [...previous, next]);
    },
    firstPage: () => setHistory([]),
  };
}
