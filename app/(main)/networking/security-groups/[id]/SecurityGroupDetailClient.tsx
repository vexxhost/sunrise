"use client";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { SecurityGroupDetailActions } from "@/components/Network/SecurityGroupDetailActions";
import { SecurityGroupRulesTable } from "@/components/Network/SecurityGroupRulesTable";
import { NeutronResourceTagsSection } from "@/components/Network/NeutronResourceTagsSection";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { Badge } from "@/components/ui/badge";
import {
  addressGroupsQueryOptions,
  securityGroupQueryOptions,
  securityGroupsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";

export function SecurityGroupDetailClient({
  addressGroupSupport,
  canManageSharing,
  id,
  projectId,
  rbacSharingSupported,
  securityGroupSharingSupported,
  regionId,
  statefulSupport,
  tagSupport,
}: {
  addressGroupSupport: OpenStackFeatureSupport;
  canManageSharing: boolean;
  id: string;
  projectId: string;
  rbacSharingSupported: boolean;
  securityGroupSharingSupported: boolean;
  regionId: string;
  statefulSupport: OpenStackFeatureSupport;
  tagSupport: OpenStackFeatureSupport;
}) {
  const group = useSuspenseQuery(
    securityGroupQueryOptions(regionId, projectId, id),
  );
  const groups = useSuspenseQuery(
    securityGroupsQueryOptions(regionId, projectId),
  );
  const addressGroups = useQuery({
    ...addressGroupsQueryOptions(regionId, projectId, rbacSharingSupported),
    enabled: addressGroupSupport.status !== "unsupported",
  });
  const owned = neutronResourceOwnedByProject(group.data, projectId);
  return (
    <div className="space-y-6">
      <RecentResourceTracker
        kind="security-group"
        id={group.data.id}
        name={group.data.name || group.data.id}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-1 size-5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
              {group.data.name || group.data.id}
            </h2>
          </div>
          <p className="mt-1 max-w-2xl text-sm wrap-anywhere text-muted-foreground">
            {group.data.description || "No description"}
          </p>
        </div>
        {owned ? (
          <SecurityGroupDetailActions
            addressGroups={addressGroups.data ?? []}
            addressGroupSupport={addressGroupSupport}
            group={group.data}
            groups={groups.data}
            projectId={projectId}
            regionId={regionId}
            statefulSupport={statefulSupport}
          />
        ) : (
          <Badge variant="outline">Read-only context</Badge>
        )}
      </div>
      {owned && securityGroupSharingSupported ? (
        <NeutronProjectSharing
          key={`${regionId}:${projectId}:${group.data.id}:sharing`}
          canManage={canManageSharing}
          resource="security_group"
          resourceId={group.data.id}
          resourceName={group.data.name}
          scope={{ regionId, projectId }}
        />
      ) : null}
      <NeutronResourceTagsSection
        owned={owned}
        projectId={projectId}
        regionId={regionId}
        resource={group.data}
        resourceType="security-group"
        support={tagSupport}
      />
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Rules</h3>
          <Badge variant="outline">
            {group.data.security_group_rules.length}
          </Badge>
        </div>
        {group.data.security_group_rules.length ? (
          <SecurityGroupRulesTable
            addressGroups={addressGroups.data ?? []}
            addressGroupSupport={addressGroupSupport}
            canManage={owned}
            groups={groups.data}
            projectId={projectId}
            regionId={regionId}
            rules={group.data.security_group_rules}
          />
        ) : (
          <div className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            No rules are defined in this security group.
          </div>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Metadata</h3>
        <div className="divide-y rounded-md border">
          {[
            ["ID", group.data.id],
            ["Project ID", group.data.project_id],
            [
              "Connection tracking",
              group.data.stateful === undefined
                ? "Not reported"
                : group.data.stateful
                  ? "Stateful"
                  : "Stateless",
            ],
            ["Created", group.data.created_at],
            ["Updated", group.data.updated_at],
          ].map(([label, value]) => (
            <div
              key={label}
              className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]"
            >
              <span className="text-muted-foreground">{label}</span>
              <span className="break-words">{value}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
