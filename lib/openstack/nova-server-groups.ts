import { withResourceLinkScope, type ResourceLinkScope } from "@/lib/resource-link-scope";

export const NOVA_SERVER_GROUPS_PATH = "/compute/server-groups";
export const NOVA_SERVER_GROUP_MEMBER_PAGE_SIZE = 10;

export function novaServerGroupHref(id: string, scope?: ResourceLinkScope) {
  return withResourceLinkScope(`${NOVA_SERVER_GROUPS_PATH}/${encodeURIComponent(id)}`, scope);
}

export const NOVA_SERVER_GROUP_POLICIES = [
  "affinity",
  "anti-affinity",
  "soft-affinity",
  "soft-anti-affinity",
] as const;

export type NovaServerGroupPolicy = (typeof NOVA_SERVER_GROUP_POLICIES)[number];

export const NOVA_SERVER_GROUP_POLICY_LABELS: Record<
  NovaServerGroupPolicy,
  string
> = {
  affinity: "Affinity",
  "anti-affinity": "Anti-affinity",
  "soft-affinity": "Soft affinity",
  "soft-anti-affinity": "Soft anti-affinity",
};

export const NOVA_SERVER_GROUP_POLICY_DESCRIPTIONS: Record<
  NovaServerGroupPolicy,
  string
> = {
  affinity: "Require members to share a compute host.",
  "anti-affinity": "Limit how many members can share a compute host.",
  "soft-affinity": "Prefer placing members on the same host.",
  "soft-anti-affinity": "Prefer spreading members across different hosts.",
};

export function novaServerGroupPolicyLabel(policy: string) {
  return NOVA_SERVER_GROUP_POLICIES.find((value) => value === policy)
    ? NOVA_SERVER_GROUP_POLICY_LABELS[policy as NovaServerGroupPolicy]
    : policy;
}

export const NOVA_SERVER_GROUP_HOST_LIMIT_MAX = 2_147_483_647;
