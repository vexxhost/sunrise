"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { portQueryOptions } from "./useNetworks";
import { serverInterfacesQueryOptions } from "./useServers";
import { collectInstanceInterfaceReads } from "@/lib/openstack/instance-interface-reads";

export function useInstanceInterfaces(
  regionId: string | undefined,
  projectId: string | undefined,
  serverId: string,
  active: boolean,
) {
  const enabled = active && Boolean(regionId && projectId && serverId);
  const attachments = useQuery({
    ...serverInterfacesQueryOptions(regionId, projectId, serverId),
    enabled,
    retry: false,
  });
  const ids =
    enabled && attachments.isSuccess
      ? [...new Set(attachments.data.map(({ port_id }) => port_id))]
      : [];
  const portQueries = useQueries({
    queries: ids.map((id) => ({
      ...portQueryOptions(regionId, projectId, id),
      retry: false,
    })),
  });
  const { ports, unavailableIds, loading } = collectInstanceInterfaceReads(
    serverId,
    projectId ?? "",
    ids,
    portQueries,
  );
  const failed = enabled && (attachments.isError || unavailableIds.length > 0);
  return {
    ports,
    unavailableIds,
    failed,
    loading: enabled && (attachments.isPending || loading),
    fetching:
      attachments.isFetching || portQueries.some((query) => query.isFetching),
    complete: enabled && attachments.isSuccess && !failed && !loading,
    refetch: () =>
      Promise.all([
        attachments.refetch(),
        ...portQueries.map((query) => query.refetch()),
      ]),
  };
}
