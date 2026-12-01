import { z } from "zod";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  MAX_ZONE_DESCRIPTION,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";

export const recordsetTypes = [
  "A",
  "AAAA",
  "CAA",
  "CNAME",
  "MX",
  "SRV",
  "TXT",
] as const;
const recordsetType = z.enum(recordsetTypes);
export type RecordsetType = z.infer<typeof recordsetType>;

export const recordsetExamples: Record<RecordsetType, string> = {
  A: "192.0.2.10\n192.0.2.11",
  AAAA: "2001:db8::10",
  CAA: '0 issue "letsencrypt.org"',
  CNAME: "www.example.net.",
  MX: "10 mail.example.net.",
  SRV: "10 5 5060 sip.example.net.",
  TXT: '"v=spf1 -all"',
};

export const srvRecordsetNameError =
  "Use a service and protocol name such as _sip._tcp.";

const recordsetFields = {
  ttl: z.int().min(0).max(MAX_ZONE_TTL).nullish(),
  description: z
    .string()
    .trim()
    .max(MAX_ZONE_DESCRIPTION)
    .transform((value) => value || null)
    .optional(),
  records: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(10_000)
        .regex(/^[^\r\n\0]+$/),
    )
    .min(1, "Enter at least one DNS value."),
};
const uuid = z.uuid().toLowerCase();
const target = { recordsetId: uuid, version: z.int().nonnegative().nullish() };
export const recordsetMutationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("create"),
    fields: z.strictObject({
      name: z.string().trim().min(1).max(MAX_ZONE_NAME),
      type: recordsetType,
      ...recordsetFields,
    }),
  }),
  z.strictObject({
    operation: z.literal("update"),
    ...target,
    fields: z
      .strictObject(recordsetFields)
      .partial()
      .refine(
        (fields) => Object.values(fields).some((value) => value !== undefined),
        "Change at least one setting.",
      ),
  }),
  z.strictObject({ operation: z.literal("delete"), ...target }),
]);
export type RecordsetMutation = z.input<typeof recordsetMutationSchema>;

const ownerLabel = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;
const targetLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const srvOwnerPrefix = /^_[a-z0-9_-]+\._[a-z0-9_-]+\.[^.]/i;
const ipv4 = z.ipv4();
const ipv6 = z.ipv6();

export function resolveRecordsetName(value: string, zoneName: string) {
  const name = value.trim().toLowerCase();
  const storedZone = zoneName.endsWith(".") ? zoneName : `${zoneName}.`;
  const zone = storedZone.toLowerCase();
  if (!name) return null;
  const absolute = `${name}.`;
  const fqdn =
    name === "@"
      ? zone
      : name.endsWith(".")
        ? name
        : absolute === zone || absolute.endsWith(`.${zone}`)
          ? absolute
          : `${name}.${zone}`;
  if (
    fqdn.length > MAX_ZONE_NAME ||
    (fqdn !== zone && !fqdn.endsWith(`.${zone}`)) ||
    !fqdn
      .slice(0, -1)
      .split(".")
      .every(
        (label, index) =>
          (index === 0 && label === "*") || ownerLabel.test(label),
      )
  )
    return null;
  // Designate compares the owner name with the stored zone suffix literally.
  return `${fqdn.slice(0, -zone.length)}${storedZone}`;
}

export function isSrvRecordsetName(fqdn: string) {
  return srvOwnerPrefix.test(fqdn);
}

function absoluteTarget(value: string) {
  const bare = value.endsWith(".") ? value.slice(0, -1) : value;
  const labels = bare.split(".");
  return bare.length < MAX_ZONE_NAME &&
    labels.length >= 2 &&
    labels.every((label) => targetLabel.test(label))
    ? `${bare}.`
    : null;
}

export function normalizeRecordsetValues(
  type: RecordsetType,
  records: string[],
) {
  if (type === "CNAME" && records.length !== 1) return null;
  const values = records.map((value) => {
    if (type === "A") return ipv4.safeParse(value).success ? value : null;
    if (type === "AAAA") return ipv6.safeParse(value).success ? value : null;
    if (type === "CNAME") return absoluteTarget(value);
    if (type === "MX") {
      const match = /^(\d{1,5})[ \t]+(\S+)$/.exec(value);
      if (!match || Number(match[1]) > 65_535) return null;
      const preference = Number(match[1]);
      const host =
        match[2] === "." && preference === 0 ? "." : absoluteTarget(match[2]);
      return host ? `${preference} ${host}` : null;
    }
    if (type === "SRV") {
      const match = /^(\d{1,5})[ \t]+(\d{1,5})[ \t]+(\d{1,5})[ \t]+(\S+)$/.exec(
        value,
      );
      if (!match) return null;
      const fields = match.slice(1, 4).map(Number);
      if (fields.some((field) => field > 65_535)) return null;
      const host = absoluteTarget(match[4]);
      return host ? [...fields, host].join(" ") : null;
    }
    if (type === "CAA") {
      const match =
        /^(\d{1,3})[ \t]+(issue|issuewild|iodef)[ \t]+(?:"([^"]+)"|([^"\s][^"]*))$/i.exec(
          value,
        );
      if (!match || Number(match[1]) > 255) return null;
      const tag = match[2].toLowerCase();
      const property = match[3] ?? match[4];
      // Designate expects no zone-file quotes and a space before each issuer parameter.
      const normalizedProperty =
        tag === "iodef" ? property : property.replace(/[ \t]*;[ \t]*/g, "; ");
      return [Number(match[1]), tag, normalizedProperty].join(" ");
    }
    return value;
  });
  if (values.some((value) => value === null)) return null;
  return values as string[];
}

export function ownsEditableRecordset(
  recordset: {
    project_id?: string | null;
    type: string;
    managed?: boolean | null;
  },
  projectId: string,
) {
  // Standard Designate v2 omits this flag and enforces management on writes.
  return (
    Boolean(recordset.project_id) &&
    normalizeMutationProjectId(recordset.project_id) ===
      normalizeMutationProjectId(projectId) &&
    recordsetType.safeParse(recordset.type).success &&
    recordset.managed !== true
  );
}

export function isRecordsetType(value: string): value is RecordsetType {
  return recordsetType.safeParse(value).success;
}

export function canChangeRecordset(
  recordset: { status: string; action: string },
  operation: "update" | "delete",
) {
  return (
    (recordset.status === "ACTIVE" && recordset.action === "NONE") ||
    (operation === "delete" && recordset.status === "ERROR")
  );
}
