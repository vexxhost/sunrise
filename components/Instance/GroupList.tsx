"use client";

import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { SecurityGroup, SecurityGroupRule, Server } from "@/types/openstack";
import { instanceNetworkCatalogQueryOptions } from "@/hooks/queries/useNetworks";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";

export function getGroupNameFromId(
  id: string | null,
  securityGroups: SecurityGroup[],
) {
  if (!id) return undefined;
  const foundSecGroup = securityGroups.find((secGroup) => secGroup.id === id);

  return foundSecGroup ? foundSecGroup.name : undefined;
}

export default function SecurityGroupListByNames({
  server,
  regionId,
  projectId,
}: {
  server: Server;
  regionId?: string;
  projectId?: string;
}) {
  const secGroupNames = [
    ...new Set((server.security_groups ?? []).map(({ name }) => name)),
  ];
  const groupsQuery = useQuery({
    ...instanceNetworkCatalogQueryOptions(
      regionId,
      projectId,
      "security-groups",
    ),
    enabled: Boolean(regionId && projectId && secGroupNames.length),
  });
  const securityGroups = groupsQuery.isSuccess ? groupsQuery.data : [];

  return (
    <DetailSection title="Security access">
      {groupsQuery.isError ? (
        <DetailField label="Details">
          <div className="flex flex-wrap items-center gap-2">
            <span role="status">Security group details unavailable.</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={groupsQuery.isFetching}
              onClick={() => void groupsQuery.refetch()}
            >
              <RefreshCw />
              Retry security groups
            </Button>
          </div>
        </DetailField>
      ) : null}
      {secGroupNames.length > 0 ? (
        secGroupNames.map((name) => {
          const matches = securityGroups.filter((group) => group.name === name);
          if (matches.length !== 1) {
            return (
              <DetailField key={name} label="Security group">
                {name}
              </DetailField>
            );
          }
          const [secGroup] = matches;
          return (
            <DetailField key={secGroup.id} label="Security group">
              <ResourceLink
                href={`/networking/security-groups/${encodeURIComponent(secGroup.id)}`}
              >
                {secGroup.name}
              </ResourceLink>
              <details>
                <summary className="cursor-pointer text-sm font-medium">
                  {secGroup.security_group_rules.length}{" "}
                  {secGroup.security_group_rules.length === 1
                    ? "rule"
                    : "rules"}
                </summary>
                <ol className="mt-2 space-y-1 border-l pl-3 text-xs text-muted-foreground">
                  {secGroup.security_group_rules.map(
                    (rule: SecurityGroupRule) => (
                      <li key={rule.id}>
                        ALLOW {rule.ethertype}
                        {rule.protocol && ` ${rule.protocol}`}
                        {(rule.port_range_min !== null ||
                          rule.port_range_max !== null) &&
                          ` ${rule.port_range_min}-${rule.port_range_max}`}
                        {` ${rule.remote_group_id ? "from" : "to"} `}
                        {rule.remote_group_id ? (
                          <ResourceLink
                            href={`/networking/security-groups/${encodeURIComponent(rule.remote_group_id)}`}
                          >
                            {getGroupNameFromId(
                              rule.remote_group_id,
                              securityGroups,
                            ) ?? rule.remote_group_id}
                          </ResourceLink>
                        ) : (
                          rule.remote_ip_prefix ||
                          (rule.ethertype === "IPv6" ? "::/0" : "0.0.0.0/0")
                        )}
                      </li>
                    ),
                  )}
                </ol>
              </details>
            </DetailField>
          );
        })
      ) : (
        <DetailField label="Security groups">No security groups reported</DetailField>
      )}
    </DetailSection>
  );
}
