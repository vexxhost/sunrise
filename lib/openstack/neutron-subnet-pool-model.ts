import { z } from "zod";
import { getCidrPrefixLength, getCidrValidationError, ipAddressRange } from "@/lib/network-address";

const id = z.uuid().toLowerCase();
export const NEUTRON_IPV6_PD_POOL_ID = "prefix_delegation";
const family = z.union([z.literal(4), z.literal(6)]);
const length = z.number().int().min(0).max(128);
const quotaError = "Enter a whole number from 0 to 2,147,483,647.";
const prefixQuota = z.int32({ error: quotaError }).nonnegative({ error: quotaError });
export const subnetPoolQuotaInputSchema = z.string().trim().regex(/^\d+$/, quotaError).transform(Number).pipe(prefixQuota);
export const subnetPoolPrefixListSchema = z.array(z.string().trim().min(1).max(64)).min(1, "Enter at least one pool prefix.").max(64);
export const subnetPoolPrefixRemovalSchema = z.strictObject({
  prefix: z.string().trim().min(1).max(64),
  revision: z.number().int().nonnegative().optional(),
});
export const subnetPoolDeleteSchema = z.strictObject({
  confirmation: z.string().min(1).max(255),
  revision: z.number().int().nonnegative().optional(),
});

export type SubnetPoolDeleteCheck = {
  isDefault: boolean;
  shared: boolean;
  ownedSubnetCount: number;
  hasOtherSubnets: boolean;
  subnets: Array<{ id: string; networkId: string; name: string | null; cidr: string }>;
};

export function subnetPoolDeletionBlockers(check: SubnetPoolDeleteCheck) {
  return [
    ...(check.ownedSubnetCount || check.hasOtherSubnets ? ["This pool still has allocated subnets."] : []),
    ...(check.shared ? ["Remove the pool's sharing grants before deleting it."] : []),
    ...(check.isDefault ? ["Unset this pool as the default before deleting it."] : []),
  ];
}
// Neutron can serialize prefix lengths as decimal strings.
const wireLength = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(length);

export const subnetPoolSchema = z.object({
  id,
  name: z.string().nullish().transform((name) => name ?? ""),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
  ip_version: family,
  min_prefixlen: wireLength,
  default_prefixlen: wireLength,
  max_prefixlen: wireLength,
  default_quota: z.union([prefixQuota, subnetPoolQuotaInputSchema]).nullish().catch(undefined),
  address_scope_id: id.nullish(),
  prefixes: z.array(z.string()).optional(),
  description: z.string().nullish(),
  revision_number: z.number().int().nonnegative().optional(),
  shared: z.boolean().optional(),
  is_default: z.boolean().optional(),
}).refine((pool) => pool.min_prefixlen <= pool.default_prefixlen &&
  pool.default_prefixlen <= pool.max_prefixlen && pool.max_prefixlen <= (pool.ip_version === 4 ? 32 : 128));

const editableFields = z.strictObject({
  name: z.string().trim().min(1, "Enter a pool name.").max(255),
  description: z.string().trim().max(255).optional(),
  minimum: length,
  defaultLength: length,
  maximum: length,
  defaultQuota: prefixQuota.optional(),
});

export const subnetPoolUpdateSchema = z.strictObject({
  changes: editableFields.partial().refine((changes) => Object.values(changes).some((value) => value !== undefined), "Change at least one field."),
  revision: z.number().int().nonnegative().optional(),
  previousQuota: prefixQuota.nullish(),
}).refine(
  ({ changes, previousQuota }) => changes.defaultQuota === undefined || previousQuota !== undefined,
  { message: "Refresh to verify the current prefix quota.", path: ["previousQuota"] },
);

export const subnetPoolScopeUpdateSchema = z.strictObject({
  addressScopeId: id.nullable(),
  previousScopeId: id.nullable(),
  revision: z.number().int().nonnegative().optional(),
  acknowledgeRoutingImpact: z.literal(true),
});

export function poolLengthBoundsError({ minimum, defaultLength, maximum }: { minimum: number; defaultLength: number; maximum: number }, ipVersion: 4 | 6) {
  const maxLength = ipVersion === 4 ? 32 : 128;
  return [minimum, defaultLength, maximum].some((value) => !Number.isInteger(value) || value < 0 || value > maxLength) ||
    minimum > defaultLength || defaultLength > maximum
    ? `Use prefix lengths from 0 to ${maxLength} with minimum ≤ default ≤ maximum.` : null;
}

export const subnetPoolCreateSchema = editableFields.extend({
  ipVersion: family,
  prefixes: subnetPoolPrefixListSchema,
  addressScopeId: id.optional(),
}).superRefine((value, context) => {
  for (const [index, prefix] of value.prefixes.entries()) {
    const error = subnetPoolPrefixError(prefix, value.ipVersion);
    if (error) context.addIssue({ code: "custom", message: `Prefix ${index + 1}: ${error}`, path: ["prefixes", index] });
  }
  const error = poolLengthBoundsError(value, value.ipVersion);
  if (error) context.addIssue({ code: "custom", message: error, path: ["maximum"] });
}).transform((value) => ({ ...value, prefixes: [...new Set(value.prefixes)] }));

export type SubnetPoolChoice = z.output<typeof subnetPoolSchema>;
export type CreateSubnetPoolInput = z.input<typeof subnetPoolCreateSchema>;
export type UpdateSubnetPoolInput = z.input<typeof subnetPoolUpdateSchema>;
export type UpdateSubnetPoolScopeInput = z.input<typeof subnetPoolScopeUpdateSchema>;
export type RemoveSubnetPoolPrefixInput = z.input<typeof subnetPoolPrefixRemovalSchema>;
export type DeleteSubnetPoolInput = z.input<typeof subnetPoolDeleteSchema>;

export function subnetPoolQuotaLabel(quota: number | null | undefined, ipVersion: 4 | 6) {
  if (quota === undefined) return "Not reported";
  if (!quota) return "No limit";
  return `${quota.toLocaleString("en-US")} ${ipVersion === 4 ? (quota === 1 ? "IPv4 address" : "IPv4 addresses") : "/64 units"}`;
}

export function subnetPoolPrefixError(prefix: string, ipVersion: 4 | 6) {
  return !/^[\da-f:.]+\/\d+$/i.test(prefix) ? `Enter a valid IPv${ipVersion} CIDR.` : getCidrValidationError(prefix, ipVersion);
}

export function subnetPoolPrefixRemovalError(prefix: string, pool: Pick<SubnetPoolChoice, "ip_version" | "prefixes">) {
  const error = subnetPoolPrefixError(prefix, pool.ip_version);
  if (error) return error;
  const removal = ipAddressRange(prefix);
  if (!removal || removal.address !== removal.start) return "Enter the network address of the CIDR to remove.";
  const current = pool.prefixes?.map(ipAddressRange);
  if (!current?.length || current.some((range) => !range || range.bits !== removal.bits))
    return "Could not verify the current pool prefixes. Refresh before removing a prefix.";
  if (!current.some((range) => range && range.start <= removal.start && range.end >= removal.end))
    return "Enter a CIDR fully contained in one of the pool's current prefixes.";
  if (current.every((range) => range && removal.start <= range.start && removal.end >= range.end))
    return "Keep at least one address range in the subnet pool.";
  return null;
}

export function poolLengthDefaults(prefixes: string[], ipVersion: 4 | 6) {
  const maximum = ipVersion === 4 ? 32 : 128;
  const lengths = prefixes.flatMap((prefix) => {
    if (!prefix.trim() || getCidrValidationError(prefix, ipVersion)) return [];
    const length = getCidrPrefixLength(prefix);
    return length === null ? [] : [length];
  });
  const minimum = lengths.length ? Math.min(...lengths) : ipVersion === 4 ? 24 : 64;
  return { minimum, defaultLength: minimum, maximum };
}
