import type { ReactNode } from "react";
import { SecurityGroupRuleActions } from "@/components/Network/SecurityGroupDetailActions";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { cn } from "@/lib/utils";
import type {
  AddressGroup,
  SecurityGroup,
  SecurityGroupRule,
} from "@/types/openstack";

export function securityGroupRulePorts({
  port_range_min: min,
  port_range_max: max,
}: Pick<SecurityGroupRule, "port_range_min" | "port_range_max">) {
  if (min == null && max == null) return "Any";
  if (min === max) return String(min);
  return `${min ?? "Any"}-${max ?? "Any"}`;
}

export function securityGroupRuleRemoteType(
  rule: Pick<
    SecurityGroupRule,
    "remote_address_group_id" | "remote_group_id" | "remote_ip_prefix"
  >,
) {
  if (rule.remote_address_group_id) return "Address group";
  if (rule.remote_group_id) return "Security group";
  if (rule.remote_ip_prefix) return "CIDR";
  return "Unrestricted";
}

function RuleCell({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <TableCell
      role="cell"
      className={cn(
        "min-w-0 p-0 whitespace-normal wrap-anywhere @min-[52rem]/rules:px-3 @min-[52rem]/rules:py-2",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="block text-xs text-muted-foreground @min-[52rem]/rules:hidden"
      >
        {label}
      </span>
      {children}
    </TableCell>
  );
}

export function SecurityGroupRulesTable({
  addressGroups,
  addressGroupSupport,
  canManage,
  groups,
  projectId,
  regionId,
  rules,
}: {
  addressGroups: AddressGroup[];
  addressGroupSupport: OpenStackFeatureSupport;
  canManage: boolean;
  groups: SecurityGroup[];
  projectId: string;
  regionId: string;
  rules: SecurityGroupRule[];
}) {
  const addressGroupById = new Map(
    addressGroups.map(({ id, name }) => [id, name]),
  );
  const groupById = new Map(groups.map(({ id, name }) => [id, name]));

  return (
    <div className="@container/rules rounded-md border">
      <Table
        role="table"
        aria-label="Security group rules"
        className="block @min-[52rem]/rules:table @min-[52rem]/rules:table-fixed"
      >
        <TableHeader
          role="rowgroup"
          className="sr-only bg-muted/30 @min-[52rem]/rules:not-sr-only @min-[52rem]/rules:table-header-group"
        >
          <TableRow role="row">
            {[
              "Direction",
              "IP version",
              "Protocol",
              "Ports",
              "Remote",
              "Description",
            ].map((label, index) => (
              <TableHead
                key={label}
                role="columnheader"
                scope="col"
                className={cn(
                  "text-xs",
                  label === "Ports" ? "w-32" : index < 3 && "w-24",
                )}
              >
                {label}
              </TableHead>
            ))}
            {canManage && (
              <TableHead role="columnheader" scope="col" className="w-24">
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody
          role="rowgroup"
          className="block @min-[52rem]/rules:table-row-group"
        >
          {rules.map((rule) => {
            const remoteId =
              rule.remote_address_group_id || rule.remote_group_id;
            const remoteKind = rule.remote_address_group_id
              ? "address-group"
              : "security-group";
            const remoteName = remoteId
              ? (rule.remote_address_group_id
                  ? addressGroupById
                  : groupById
                ).get(remoteId) || remoteId
              : rule.remote_ip_prefix || "Any";
            return (
              <TableRow
                key={rule.id}
                role="row"
                className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-3 hover:bg-transparent @min-[52rem]/rules:table-row @min-[52rem]/rules:p-0"
              >
                <RuleCell label="Direction">
                  <span className="capitalize">{rule.direction}</span>
                </RuleCell>
                <RuleCell label="IP version">{rule.ethertype}</RuleCell>
                <RuleCell label="Protocol">
                  {rule.protocol ? rule.protocol.toUpperCase() : "Any"}
                </RuleCell>
                <RuleCell label="Ports">
                  <span className="whitespace-nowrap tabular-nums">
                    {securityGroupRulePorts(rule)}
                  </span>
                </RuleCell>
                <RuleCell label="Remote" className="col-span-2">
                  <span className="block text-xs text-muted-foreground">
                    {securityGroupRuleRemoteType(rule)}
                  </span>
                  {remoteId ? (
                    <ResourceLink
                      className="block font-mono text-xs @min-[52rem]/rules:truncate"
                      href={resourceDetailHref(remoteKind, remoteId)}
                      title={remoteName}
                      prefetch={false}
                    >
                      {remoteName}
                    </ResourceLink>
                  ) : (
                    <span className="block font-mono text-xs">
                      {remoteName}
                    </span>
                  )}
                </RuleCell>
                <RuleCell label="Description" className="col-span-2">
                  <span
                    className="block text-muted-foreground @min-[52rem]/rules:truncate"
                    title={rule.description || undefined}
                  >
                    {rule.description || "-"}
                  </span>
                </RuleCell>
                {canManage && (
                  <TableCell
                    role="cell"
                    className="col-span-2 p-0 @min-[52rem]/rules:px-3 @min-[52rem]/rules:py-2"
                  >
                    <SecurityGroupRuleActions
                      addressGroups={addressGroups}
                      addressGroupSupport={addressGroupSupport}
                      groups={groups}
                      projectId={projectId}
                      regionId={regionId}
                      rule={rule}
                    />
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
