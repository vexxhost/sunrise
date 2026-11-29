import { z } from "zod";

import type {
  OctaviaL7Policy,
  OctaviaL7Rule,
  OctaviaListener,
  OctaviaPool,
} from "@/types/openstack";

export const L7_PATH_COMPARISONS = ["STARTS_WITH", "EQUAL_TO"] as const;
export const L7_PATH_MAX_LENGTH = 255;
export const L7_HOST_VALUE_MAX_LENGTH = 255;
export const L7_HEADER_FIELD_MAX_LENGTH = 255;
export const L7_POLICY_MAX_RULES = 50;
export const L7_POOL_ACTION = "REDIRECT_TO_POOL";

const l7PathRuleSchema = z
  .object({
    type: z.literal("PATH"),
    compare_type: z.enum(L7_PATH_COMPARISONS),
    value: z
      .string()
      .max(L7_PATH_MAX_LENGTH)
      .refine(
        (value) =>
          /^\/(?!\/)(?:[-A-Za-z0-9._~!&()*+,;=:@/]|%[0-9a-f]{2})*$/i.test(
            value,
          ) && !/\s/.test(value),
        "Enter a path starting with /, without a host, query string, or fragment.",
      ),
  })
  .strict();

const ipv6AddressSchema = z.ipv6();

const l7HostnameRuleSchema = z.strictObject({
  type: z.literal("HOST_NAME"),
  compare_type: z.literal("EQUAL_TO"),
  value: z
    .string()
    .max(L7_HOST_VALUE_MAX_LENGTH)
    .refine((value) => {
      // Amphora compares the full Host header, including an explicit port.
      const match =
        /^(?:\[([a-f0-9:.]+)\]|([a-z0-9.-]+))(?::([0-9]{1,5}))?$/i.exec(value);
      if (!match || match[0] !== value) return false;
      const [, literal, hostname, port] = match;
      if (port !== undefined && (Number(port) < 1 || Number(port) > 65535))
        return false;
      if (literal !== undefined)
        return ipv6AddressSchema.safeParse(literal).success;

      const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
      return (
        host.length <= 253 &&
        host
          .split(".")
          .every((label) =>
            /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
          )
      );
    }, "Enter a hostname, IPv4 address, or bracketed IPv6 address (for example, [2001:db8::10]), with an optional port."),
});

const l7HeaderRuleSchema = z.strictObject({
  type: z.literal("HEADER"),
  compare_type: z.literal("EQUAL_TO"),
  key: z
    .string()
    .min(1, "Enter a header name.")
    .max(L7_HEADER_FIELD_MAX_LENGTH)
    .refine(
      (key) => !/[^a-z0-9_-]/i.test(key),
      "Use letters, numbers, hyphens, or underscores in the header name.",
    ),
  value: z
    .string()
    .min(1, "Enter a header value.")
    .max(L7_HEADER_FIELD_MAX_LENGTH)
    .refine(
      (value) => !/[^a-z0-9._~:/@+-]/i.test(value),
      "Enter a single header value using letters, numbers, or . _ ~ : / @ + -.",
    ),
});

export const l7RuleSettingsSchema = z.discriminatedUnion("type", [
  l7PathRuleSchema,
  l7HostnameRuleSchema,
  l7HeaderRuleSchema,
]);

export type L7RuleSettings = z.infer<typeof l7RuleSettingsSchema>;

export const l7RuleSnapshotSchema = z.strictObject({
  id: z.uuid().toLowerCase(),
  settings: l7RuleSettingsSchema,
});

export const l7RuleSetSnapshotSchema = z
  .array(l7RuleSnapshotSchema)
  .max(L7_POLICY_MAX_RULES)
  .refine((rules) => new Set(rules.map(({ id }) => id)).size === rules.length);

export type L7RuleSnapshot = z.infer<typeof l7RuleSnapshotSchema>;

export const l7PoolPolicySchema = z
  .object({
    name: z.string().max(255),
    description: z.string().max(255),
    redirect_pool_id: z.uuid().toLowerCase(),
  })
  .strict();

export type L7PoolPolicySettings = z.infer<typeof l7PoolPolicySchema>;

export type L7RoutingPool = Pick<
  OctaviaPool,
  "id" | "name" | "protocol" | "provisioning_status"
>;

export function isL7HttpListener(listener: Pick<OctaviaListener, "protocol">) {
  return listener.protocol === "HTTP";
}

export function isL7HttpPool(
  pool: Pick<OctaviaPool, "protocol" | "provisioning_status">,
) {
  return pool.protocol === "HTTP" && pool.provisioning_status === "ACTIVE";
}

export function l7PolicyRuleIds(policy: Pick<OctaviaL7Policy, "rules">) {
  const parsed = z
    .array(z.object({ id: z.uuid().toLowerCase() }))
    .max(L7_POLICY_MAX_RULES)
    .safeParse(policy.rules);
  if (!parsed.success) return null;
  const ids = parsed.data.map(({ id }) => id);
  return new Set(ids).size === ids.length ? ids : null;
}

export function readL7PolicyOrder(
  listener: Pick<OctaviaListener, "l7policies">,
  policies: readonly Pick<OctaviaL7Policy, "id" | "position">[],
) {
  const references = z
    .array(z.object({ id: z.uuid() }))
    .safeParse(listener.l7policies);
  if (!references.success || references.data.length !== policies.length)
    return null;

  const remaining = new Set(references.data.map(({ id }) => id));
  const ordered = policies.toSorted((a, b) => a.position - b.position);
  if (
    ordered.some(
      ({ id, position }, index) =>
        position !== index + 1 || !remaining.delete(id),
    )
  )
    return null;

  return ordered.map(({ id }) => id);
}

export function readL7PoolPolicy(policy: OctaviaL7Policy) {
  if (policy.action !== L7_POOL_ACTION) return null;
  const parsed = l7PoolPolicySchema.safeParse({
    name: policy.name ?? "",
    description: policy.description ?? "",
    redirect_pool_id: policy.redirect_pool_id,
  });
  return parsed.success ? parsed.data : null;
}

export function readL7RuleSettings(rule: OctaviaL7Rule) {
  if (
    rule.invert !== false ||
    rule.admin_state_up !== true ||
    (rule.type !== "HEADER" && rule.key != null)
  )
    return null;
  const parsed = l7RuleSettingsSchema.safeParse({
    type: rule.type,
    compare_type: rule.compare_type,
    value: rule.value,
    ...(rule.type === "HEADER" ? { key: rule.key } : {}),
  });
  return parsed.success ? parsed.data : null;
}

export function sameL7RuleSettings(a: L7RuleSettings, b: L7RuleSettings) {
  return (
    a.type === b.type &&
    a.compare_type === b.compare_type &&
    a.value === b.value &&
    (a.type !== "HEADER" || (b.type === "HEADER" && a.key === b.key))
  );
}

export function readL7RuleSet(
  policy: Pick<OctaviaL7Policy, "id" | "rules">,
  rules: readonly OctaviaL7Rule[],
): L7RuleSnapshot[] | null {
  const ids = l7PolicyRuleIds(policy);
  if (!ids || ids.length !== rules.length) return null;
  const remaining = new Set(ids);
  const result: L7RuleSnapshot[] = [];
  for (const rule of rules) {
    if (typeof rule?.id !== "string" || rule.l7policy_id !== policy.id)
      return null;
    const id = rule.id.toLowerCase();
    if (!remaining.delete(id)) return null;
    const settings = readL7RuleSettings(rule);
    if (!settings) return null;
    result.push({ id, settings });
  }
  return result;
}

export function sameL7RuleSet(
  current: L7RuleSnapshot[],
  before: L7RuleSnapshot[],
) {
  if (current.length !== before.length) return false;
  const settingsById = new Map(
    current.map(({ id, settings }) => [id, settings]),
  );
  return before.every(({ id, settings }) => {
    const latest = settingsById.get(id);
    return latest !== undefined && sameL7RuleSettings(latest, settings);
  });
}

export function formatL7RuleMatch(settings: L7RuleSettings) {
  return settings.type === "HEADER"
    ? `${settings.key}: ${settings.value}`
    : settings.value;
}

export function sameL7PoolPolicy(
  a: L7PoolPolicySettings,
  b: L7PoolPolicySettings,
) {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.redirect_pool_id === b.redirect_pool_id
  );
}
