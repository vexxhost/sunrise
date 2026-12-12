import { z } from "zod";

export const MAX_ZONE_TTL = 2_147_483_647;
export const MAX_ZONE_DESCRIPTION = 160;
export const MAX_ZONE_NAME = 254;
export const designateZoneDeletionName = z.string().max(MAX_ZONE_NAME).regex(/^(?:[a-z0-9-]+\.)+$/i);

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

const description = z
  .string()
  .trim()
  .max(MAX_ZONE_DESCRIPTION)
  .transform((value) => value || null)
  .optional();
const zoneFields = z.strictObject({
  email: z.string().trim().max(255).pipe(z.email("Enter a valid SOA email.")),
  description,
  ttl: z.int().min(0).max(MAX_ZONE_TTL).optional(),
});
const id = z.uuid().toLowerCase();
const ipv4 = z.ipv4();
const primaryServer = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const [host, portText, ...extra] = value.split(":");
    const port = portText === undefined ? 53 : Number(portText);
    if (
      !ipv4.safeParse(host).success ||
      extra.length ||
      (portText !== undefined && !/^\d{1,5}$/.test(portText)) ||
      port < 1 ||
      port > 65_535
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Enter an IPv4 primary server, optionally with a port from 1 to 65535.",
      });
      return z.NEVER;
    }
    return port === 53 ? host : `${host}:${port}`;
  });

export const secondaryZonePrimaryServersSchema = z
  .array(primaryServer)
  .min(1, "Enter at least one primary server.")
  .max(10, "Enter no more than 10 primary servers.")
  .refine((servers) => new Set(servers).size === servers.length, {
    message: "Primary servers must be unique.",
  });

export const zoneMutationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    fields: zoneFields.extend({ name }),
  }),
  z.strictObject({
    operation: z.literal("create-secondary"),
    fields: z.strictObject({
      name,
      description,
      masters: secondaryZonePrimaryServersSchema,
    }),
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
  z.strictObject({
    operation: z.literal("refresh-secondary"),
    zoneId: id,
  }),
]);

export type ZoneMutation = z.input<typeof zoneMutationSchema>;

export function canChangePrimaryZone(
  zone: { type: string; status: string; action: string },
  operation: "update" | "delete",
) {
  if (zone.type !== "PRIMARY") return false;
  if (zone.status === "ACTIVE" && zone.action === "NONE") return true;
  return operation === "delete" && zone.status === "ERROR";
}

type ZoneState = Parameters<typeof canChangePrimaryZone>[0];

export function canDeleteZone(zone: ZoneState) {
  return zone.type === "SECONDARY"
    ? (zone.status === "ACTIVE" && zone.action === "NONE") ||
        zone.status === "ERROR"
    : canChangePrimaryZone(zone, "delete");
}

export function canRefreshSecondaryZone(zone: ZoneState) {
  return (
    zone.type === "SECONDARY" &&
    ((zone.status === "ACTIVE" && zone.action === "NONE") ||
      (zone.status === "ERROR" && zone.action !== "DELETE"))
  );
}
