"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { serversQueryOptions } from "@/hooks/queries/useServers";
import { loadFloatingIpTargetCatalog } from "@/lib/openstack/nova-network-catalog-actions";
import { buildFloatingIpPortOptions } from "@/lib/openstack/neutron-floating-ip";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";

export function useFloatingIpTargets({
  projectId,
  regionId,
  enabled,
  includeInstanceNames = false,
}: {
  projectId: string;
  regionId: string;
  enabled: boolean;
  includeInstanceNames?: boolean;
}) {
  const catalog = useQuery({
    queryKey: [regionId, projectId, "floating-ip-target-catalog"],
    queryFn: async () => {
      const data = await loadFloatingIpTargetCatalog({ projectId, regionId });
      if (!data) throw new Error("Could not load eligible internal targets.");
      return data;
    },
    enabled,
    retry: false,
  });
  const servers = useQuery({
    ...serversQueryOptions(regionId, projectId, undefined, {
      errorMode: "return-null",
    }),
    enabled: enabled && includeInstanceNames,
    retry: false,
  });
  const namesPending = includeInstanceNames && servers.isPending;
  const ready =
    enabled && catalog.isSuccess && !catalog.isFetching && !namesPending;
  const data = ready ? catalog.data : undefined;
  const serverRows =
    includeInstanceNames && servers.isSuccess ? servers.data : undefined;
  const options = useMemo(
    () =>
      data
        ? buildFloatingIpPortOptions({
            externalNetworkIds: data.externalNetworkIds,
            ports: data.ports.filter(
              (port) =>
                neutronResourceOwnedByProject(port, projectId) &&
                typeof port.device_owner === "string" &&
                Array.isArray(port.fixed_ips) &&
                port.fixed_ips.every(
                  (address) => typeof address?.ip_address === "string",
                ),
            ),
            servers: serverRows,
          })
        : [],
    [data, projectId, serverRows],
  );

  return {
    options,
    ready,
    loading:
      enabled &&
      (catalog.isPending ||
        catalog.isFetching ||
        (catalog.isSuccess && namesPending)),
    failed: enabled && catalog.isError,
    retry: () => void catalog.refetch(),
  };
}
