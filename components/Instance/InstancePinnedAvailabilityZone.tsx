"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MutationScope } from "@/lib/mutations";
import { getNovaInstancePlacement } from "@/lib/openstack/nova-instance-placement-actions";

export function instancePlacementQueryOptions(
  scope: MutationScope,
  id: string,
) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "server", id, "placement"],
    queryFn: () => getNovaInstancePlacement(scope, id),
    retry: false,
  });
}

export function InstancePinnedAvailabilityZone({
  scope,
  id,
}: {
  scope: MutationScope;
  id: string;
}) {
  const query = useQuery(instancePlacementQueryOptions(scope, id));
  if (query.isPending) {
    return (
      <span role="status" className="text-muted-foreground">
        Loading...
      </span>
    );
  }
  if (query.isError || !query.data?.ok) {
    const error = query.data?.ok === false ? query.data.error : undefined;
    return (
      <span className="inline-flex items-center gap-1">
        <span className="text-muted-foreground" title={error?.message}>
          Unavailable
        </span>
        {error?.retryable !== false ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Retry pinned availability zone"
            title="Retry pinned availability zone"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
        ) : null}
      </span>
    );
  }
  const placement = query.data.data;
  if (placement.status === "unsupported") {
    return (
      <span className="text-muted-foreground" title={query.data.message}>
        Not supported
      </span>
    );
  }
  return placement.pinnedAvailabilityZone === null
    ? "Not pinned"
    : (placement.pinnedAvailabilityZone ?? "Not reported");
}
