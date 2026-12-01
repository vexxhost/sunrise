import { z } from "zod";

export const MAX_ZONE_TTL = 2_147_483_647;
export const MAX_ZONE_DESCRIPTION = 160;
export const MAX_ZONE_NAME = 254;

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const name = z
  .string()
  .trim()
  .transform((value) => (value.endsWith(".") ? value : `${value}.`))
  .refine((value) => {
    const labels = value.slice(0, -1).split(".");
    return (
      value.length <= MAX_ZONE_NAME &&
      labels.length >= 2 &&
      labels.every((label) => dnsLabel.test(label))
    );
  }, "Enter a DNS zone name such as example.org. Use Punycode for international names.");

const zoneFields = z.strictObject({
  email: z.string().trim().max(255).pipe(z.email("Enter a valid SOA email.")),
  description: z
    .string()
    .trim()
    .max(MAX_ZONE_DESCRIPTION)
    .transform((value) => value || null)
    .optional(),
  ttl: z.int().min(0).max(MAX_ZONE_TTL).optional(),
});
const id = z.uuid().toLowerCase();

export const primaryZoneMutationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    fields: zoneFields.extend({ name }),
  }),
  z.strictObject({
    operation: z.literal("update"),
    zoneId: id,
    version: z.int().nonnegative().nullish(),
    fields: zoneFields
      .partial()
      .refine(
        (value) => Object.values(value).some((field) => field !== undefined),
        "Change at least one setting.",
      ),
  }),
  z.strictObject({
    operation: z.literal("delete"),
    zoneId: id,
    confirmation: z
      .string()
      .min(1, "Enter the DNS zone name to confirm deletion.")
      .max(MAX_ZONE_NAME),
  }),
]);

export type PrimaryZoneMutation = z.input<typeof primaryZoneMutationSchema>;

export function canChangePrimaryZone(
  zone: { type: string; status: string; action: string },
  operation: "update" | "delete",
) {
  if (zone.type !== "PRIMARY") return false;
  if (zone.status === "ACTIVE" && zone.action === "NONE") return true;
  return operation === "delete" && zone.status === "ERROR";
}
