"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { z } from "zod";
import { IDCell } from "@/components/DataTable/IDCell";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { serverGroupQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import type { ResourceLinkScope } from "@/lib/resource-link-scope";
import {
  novaServerGroupHref,
  novaServerGroupPolicyLabel,
} from "@/lib/openstack/nova-server-groups";

const groupIdsSchema = z.array(z.uuid().toLowerCase());

function ServerGroupRead({ id, scope }: { id: string; scope: ResourceLinkScope }) {
  const query = useQuery({
    ...serverGroupQueryOptions(scope, id),
    retry: false,
  });
  const group =
    query.isSuccess && query.data.ok && query.data.data.id === id
      ? query.data.data
      : undefined;

  if (group) {
    return (
      <>
        <ResourceLink href={novaServerGroupHref(id, scope)} prefetch={false}>
          {group.name}
        </ResourceLink>
        <p className="text-xs text-muted-foreground">
          {novaServerGroupPolicyLabel(group.policy)}
          {group.policy === "anti-affinity"
            ? ` \u00b7 Max ${group.rules.max_server_per_host ?? 1} per host`
            : null}
        </p>
      </>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <IDCell value={id} copyLabel="Copy server group ID" />
      {query.isPending ? (
        <span role="status" className="text-xs text-muted-foreground">
          Loading group details...
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <span className="text-xs text-muted-foreground">
            Group details unavailable
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Retry server group details"
            title="Retry server group details"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
        </span>
      )}
    </div>
  );
}

export function InstanceServerGroupMembership({
  ids,
  regionId,
  projectId,
}: {
  ids?: string[];
  regionId?: string;
  projectId?: string;
}) {
  const parsed = groupIdsSchema.safeParse(ids);
  if (!parsed.success)
    return <span className="text-muted-foreground">Not reported</span>;
  if (!parsed.data.length) return "No server group";

  return (
    <ul className="space-y-2">
      {[...new Set(parsed.data)].map((id) => (
        <li key={id}>
          {regionId && projectId ? (
            <ServerGroupRead id={id} scope={{ regionId, projectId }} />
          ) : (
            <IDCell value={id} copyLabel="Copy server group ID" />
          )}
        </li>
      ))}
    </ul>
  );
}
