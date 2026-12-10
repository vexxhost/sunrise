"use client";

import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NetworkPickerLabel } from "@/components/Network/NetworkPickerLabel";
import type { QosPolicyChoice } from "@/lib/openstack/neutron-policy-resource-choices";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export const QOS_POLICY_CLOUD_DEFAULT = "__cloud-default__";
export const QOS_POLICY_NONE = "__none__";

export function qosPolicySelection(
  policyId: string | null | undefined,
  emptyValue = QOS_POLICY_NONE,
) {
  return policyId ?? emptyValue;
}

export function qosPolicyIdFromSelection(value: string) {
  return value === QOS_POLICY_NONE || value === QOS_POLICY_CLOUD_DEFAULT
    ? null
    : value;
}

export function optionalQosPolicyIdFromSelection(value: string) {
  return qosPolicyIdFromSelection(value) ?? undefined;
}

export function changedQosPolicyIdFromSelection(
  value: string,
  currentPolicyId: string | null | undefined,
) {
  const selectedPolicyId = qosPolicyIdFromSelection(value);
  return selectedPolicyId === (currentPolicyId ?? null)
    ? undefined
    : selectedPolicyId;
}

export function QosPolicyLink({
  policies,
  policyId,
  overriddenBy,
}: {
  policies: QosPolicyChoice[];
  policyId: string | null | undefined;
  overriddenBy?: string | null;
}) {
  if (!policyId) return "None";
  const policy = policies.find(({ id }) => id === policyId);
  const label = policy ? (
    <ResourceLink
      href={resourceDetailHref("qos-policy", policy.id)}
      className="[overflow-wrap:anywhere]"
      prefetch={false}
    >
      {policy.name || policy.id}
    </ResourceLink>
  ) : <code className="[overflow-wrap:anywhere]">{policyId}</code>;
  if (!overriddenBy || policyId === overriddenBy) return label;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {label}
      <Badge variant="outline">Overridden</Badge>
    </span>
  );
}

export function QosPolicySelect({
  description,
  disabled,
  emptyLabel,
  emptyValue = QOS_POLICY_NONE,
  error = false,
  id,
  loading,
  onValueChange,
  policies,
  value,
}: {
  description: string;
  disabled: boolean;
  emptyLabel: string;
  emptyValue?: typeof QOS_POLICY_CLOUD_DEFAULT | typeof QOS_POLICY_NONE;
  error?: boolean;
  id: string;
  loading: boolean;
  onValueChange: (value: string) => void;
  policies: QosPolicyChoice[];
  value: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>QoS policy</Label>
      <Select
        value={value}
        disabled={disabled || loading}
        onValueChange={onValueChange}
      >
        <SelectTrigger className="h-14 min-w-0" id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="w-[var(--radix-select-trigger-width)]">
          <SelectItem value={emptyValue}>{emptyLabel}</SelectItem>
          {value !== QOS_POLICY_NONE &&
          value !== QOS_POLICY_CLOUD_DEFAULT &&
          !policies.some((policy) => policy.id === value) ? (
            <SelectItem value={value}>{value}</SelectItem>
          ) : null}
          {policies.map((policy) => (
            <SelectItem
              key={policy.id}
              className="[&>span:last-child]:min-w-0"
              value={policy.id}
              textValue={policy.name || policy.id}
            >
              <NetworkPickerLabel network={policy} unnamed="Unnamed QoS policy" />
            </SelectItem>
          ))}
          {!loading && error ? (
            <SelectItem value="__unavailable__" disabled>
              QoS policies could not be loaded
            </SelectItem>
          ) : !loading && policies.length === 0 ? (
            <SelectItem value="__unavailable__" disabled>
              No QoS policies available
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  );
}
