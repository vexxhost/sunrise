"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { DetailSection } from "@/components/Instance/DetailFields";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { serverGroupMembersQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { instanceTabHref } from "@/lib/openstack/nova-instance-navigation";
import { NOVA_SERVER_GROUP_MEMBER_PAGE_SIZE as pageSize } from "@/lib/openstack/nova-server-groups";
import type { ResourceLinkScope } from "@/lib/resource-link-scope";

export function ServerGroupMembers({
  groupId, members, scope,
}: {
  groupId: string;
  members: readonly string[];
  scope: ResourceLinkScope;
}) {
  const [requestedPage, setPage] = useState(0);
  const ids = [...new Set(members)];
  const last = Math.max(0, Math.ceil(ids.length / pageSize) - 1);
  const page = Math.min(requestedPage, last);
  const visible = ids.slice(page * pageSize, (page + 1) * pageSize);
  const query = useQuery(serverGroupMembersQueryOptions(scope, groupId, visible));
  const result = query.data;
  const details = !query.isError && result?.ok ? result.data : [];
  const unverified = query.isError || details.some(({ state }) => state === "unverified");
  const needsRetry = unverified || (result?.ok === false && result.error.retryable);
  return (
    <DetailSection
      title={`Members (${ids.length})`}
      actions={last > 0 ? (
        <CursorPageNavigation
          label="Server group member pages"
          resource="member"
          pageNumber={page + 1}
          canNext={page < last}
          onPrevious={() => setPage(page - 1)}
          onNext={() => setPage(page + 1)}
        />
      ) : undefined}
    >
      {visible.length ? (
        <>
          {query.isPending || unverified || result?.ok === false ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
              <p role="status" className="text-sm text-muted-foreground">
                {query.isPending ? "Loading member details..." : "Some member details could not be verified."}
              </p>
              {needsRetry ? (
                <Button
                  type="button" variant="outline" size="sm"
                  loading={query.isFetching} onClick={() => void query.refetch()}
                >
                  <RefreshCw /> Retry member details
                </Button>
              ) : null}
            </div>
          ) : null}
          <ul className="divide-y">
            {visible.map((id) => {
              const member = details.find((entry) => entry.id === id);
              return (
                <li key={id} className="min-w-0 space-y-0.5 px-3 py-2">
                  {member?.state === "available" ? (
                    <ResourceLink href={instanceTabHref(id, "overview", scope)} prefetch={false} className="text-sm wrap-anywhere">
                      {member.name || "Unnamed instance"}
                    </ResourceLink>
                  ) : member?.state === "unavailable" ? (
                    <p className="text-sm text-muted-foreground">Instance unavailable</p>
                  ) : null}
                  <ResourceDetailId id={id} label="Copy instance ID" />
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">No members</p>
      )}
    </DetailSection>
  );
}
