"use client";

import { useQuery } from "@tanstack/react-query";
import { useInventoryPageHistory } from "@/hooks/useInventoryPageHistory";
import { listCinderSnapshotPage } from "@/lib/openstack/cinder-snapshot-read-actions";
import type { CinderSnapshotFilters } from "@/lib/openstack/cinder-snapshot-filter";
import { isSnapshotTransitioning } from "@/lib/openstack/storage-lifecycle";

type Scope = { regionId?: string; projectId?: string };

export function snapshotPagesKey({ regionId, projectId }: Scope, volumeId?: string | null) {
  const project = [regionId, projectId, "snapshots"] as const;
  return volumeId === undefined ? project : [...project, volumeId] as const;
}

export function useCinderSnapshotPage(scope: Scope, {
  volumeId = null, name = null, status = null,
}: Partial<CinderSnapshotFilters> = {}, { restoreOnBack = false } = {}) {
  const [history, setHistory] = useInventoryPageHistory(restoreOnBack
    ? JSON.stringify(["snapshots", scope.regionId, scope.projectId, volumeId, name, status])
    : null);
  const cursor = history.at(-1) ?? null;
  const enabled = Boolean(scope.regionId && scope.projectId);
  const query = useQuery({
    queryKey: [...snapshotPagesKey(scope, volumeId), status, name, cursor],
    queryFn: () => listCinderSnapshotPage(scope, cursor, { volumeId, name, status }),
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
      ? "Could not load snapshots."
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
