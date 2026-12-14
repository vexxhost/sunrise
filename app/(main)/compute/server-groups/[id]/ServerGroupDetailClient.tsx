"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ArrowLeft, RefreshCw, Trash2 } from "lucide-react";
import { IDCell } from "@/components/DataTable/IDCell";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import type { MutationScope } from "@/lib/mutations";
import {
  NOVA_SERVER_GROUPS_PATH,
  novaServerGroupPolicyLabel,
} from "@/lib/openstack/nova-server-groups";
import { serverGroupQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { SERVER_GROUP_LIST_ID } from "@/lib/resource-detail-paths";
import { DeleteServerGroupDialog } from "../ServerGroupDialogs";

export function ServerGroupDetailClient({
  id,
  scope,
}: {
  id: string;
  scope: MutationScope;
}) {
  const router = useRouter();
  const query = useQuery(serverGroupQueryOptions(scope, id));
  const [deleteOpen, setDeleteOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn(() => headingRef.current);
  const result = query.data;
  if (query.isPending) {
    return (
      <div
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner /> Loading server group...
      </div>
    );
  }
  if (!result?.ok) {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl font-semibold">Server group unavailable</h1>
        <MutationAlert>
          {result?.error.message ?? "Could not load the server group."}
        </MutationAlert>
        <div className="flex flex-wrap gap-2">
          <ResourceLink
            className={buttonVariants({ variant: "outline" })}
            href={NOVA_SERVER_GROUPS_PATH}
          >
            <ArrowLeft /> Server Groups
          </ResourceLink>
          <Button
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw /> Retry
          </Button>
        </div>
      </div>
    );
  }
  const group = result.data;
  return (
    <div className="max-w-screen-xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-semibold [overflow-wrap:anywhere]"
          >
            {group.name}
          </h1>
          <div className="mt-1 flex items-center gap-1">
            <p className="min-w-0 truncate font-mono text-sm text-muted-foreground">
              {group.id}
            </p>
            <CopyButton
              size="icon-sm"
              value={group.id}
              label="Copy server group ID"
            />
          </div>
        </div>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          tone="danger"
          aria-haspopup="dialog"
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2 /> Delete server group
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <DetailSection title="Placement">
          <DetailField label="Policy">
            {novaServerGroupPolicyLabel(group.policy)}
          </DetailField>
          {group.policy === "anti-affinity" ? (
            <DetailField label="Maximum members per host">
              {group.rules.max_server_per_host ?? 1}
            </DetailField>
          ) : null}
          <DetailField label="Project ID" className="font-mono">
            {group.project_id}
          </DetailField>
          <DetailField label="User ID" className="font-mono">
            {group.user_id || "-"}
          </DetailField>
        </DetailSection>
        <DetailSection title={`Members (${group.members.length})`}>
          {group.members.length ? (
            <ul className="divide-y">
              {group.members.map((member) => (
                <li key={member} className="px-3 py-2">
                  <IDCell
                    value={member}
                    href={`/compute/instances/${member}/overview`}
                    copyLabel="Copy instance ID"
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              No members
            </p>
          )}
        </DetailSection>
      </div>
      {deleteOpen ? (
        <DeleteServerGroupDialog
          scope={scope}
          group={group}
          onClose={() => setDeleteOpen(false)}
          onCloseAutoFocus={onCloseAutoFocus}
          onDeleted={() => {
            skipFocusReturn();
            router.replace(
              `${NOVA_SERVER_GROUPS_PATH}#${SERVER_GROUP_LIST_ID}`,
            );
          }}
        />
      ) : null}
    </div>
  );
}
