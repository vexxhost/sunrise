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
  "HTTPS",
  "MX",
  "NS",
  "PTR",
  "SRV",
  "SVCB",
  "TXT",
] as const;
const recordsetType = z.enum(recordsetTypes);
export type RecordsetType = z.infer<typeof recordsetType>;

export const recordsetExamples: Record<RecordsetType, string> = {
  A: "192.0.2.10\n192.0.2.11",
  AAAA: "2001:db8::10",
  CAA: '0 issue "letsencrypt.org"',
  CNAME: "www.example.net.",
  HTTPS: "1 edge.example.net. alpn=h2,h3",
  MX: "10 mail.example.net.",
  NS: "ns1.example.net.\nns2.example.net.",
  PTR: "host.example.net.",
  SRV: "10 5 5060 sip.example.net.",
  SVCB: "1 resolver.example.net. alpn=h2 dohpath=/dns-query{?dns}",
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

export const MAX_RECORDSET_ADDRESS_LENGTH = 45;

export function canonicalRecordsetIpv6(address: string) {
  if (!ipv6.safeParse(address).success) return null;
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

function validOwnerLabels(labels: string[]) {
  return labels.every(
    (label, index) => (index === 0 && label === "*") || ownerLabel.test(label),
  );
}

// Designate's readable types include records Sunrise does not create or edit.
export const recordsetLookupTypes = [
  "all",
  "A",
  "AAAA",
  "CAA",
  "CERT",
  "CNAME",
  "HTTPS",
  "MX",
  "NAPTR",
  "NS",
  "PTR",
  "SOA",
  "SPF",
  "SRV",
  "SSHFP",
  "SVCB",
  "TLSA",
  "TXT",
] as const;
export const recordsetLookupStatuses = [
  "all",
  "ACTIVE",
  "PENDING",
  "ERROR",
] as const;

export const recordsetLookupSchema = z
  .object({
    name: z.string().trim().toLowerCase().default(""),
    nameMatch: z
      .enum(["exact", "contains"], { error: "Select a valid name match." })
      .optional(),
    type: z
      .enum(recordsetLookupTypes, { error: "Select a valid record type." })
      .default("all"),
    status: z
      .enum(recordsetLookupStatuses, {
        error: "Select a valid recordset status.",
      })
      .optional(),
    address: z
      .string()
      .trim()
      .max(MAX_RECORDSET_ADDRESS_LENGTH)
      .pipe(
        z.union([z.literal(""), ipv4, ipv6], {
          error: "Enter a single IPv4 or IPv6 address without a prefix length.",
        }),
      )
      .transform((value) =>
        value ? (canonicalRecordsetIpv6(value) ?? value) : undefined,
      )
      .optional(),
  })
  .transform((filters, ctx) => {
    const { name, nameMatch } = filters;
    if (!name) return filters;
    if (nameMatch === "contains") {
      if (name.length <= MAX_ZONE_NAME && /^[a-z0-9._-]+$/.test(name))
        return filters;
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Enter part of a record name without wildcards.",
      });
      return z.NEVER;
    }

    const fqdn = name.endsWith(".") ? name : `${name}.`;
    const labels = fqdn.slice(0, -1).split(".");
    if (
      fqdn.length <= MAX_ZONE_NAME &&
      labels.length >= 2 &&
      validOwnerLabels(labels)
    ) {
      return { ...filters, name: fqdn };
    }
    ctx.addIssue({
      code: "custom",
      path: ["name"],
      message: "Enter a full record name such as www.example.org.",
    });
    return z.NEVER;
  })
  .refine(
    ({ address, type }) =>
      !address ||
      type === "all" ||
      type === (address.includes(":") ? "AAAA" : "A"),
    {
      path: ["type"],
      error: "Use A for IPv4 addresses or AAAA for IPv6 addresses.",
    },
  );
export type RecordsetLookup = z.output<typeof recordsetLookupSchema>;

const recordsetPageMarkerSchema = z
  .string()
  .transform((value) => value.split(":"))
  .pipe(z.tuple([uuid, uuid]))
  .transform(([zoneId, id]) => ({ zoneId, id }));
export type RecordsetPageMarker = z.output<typeof recordsetPageMarkerSchema>;

export const recordsetPageCursorSchema = z
  .object({
    after: recordsetPageMarkerSchema.optional(),
    before: recordsetPageMarkerSchema.optional(),
  })
  .refine(({ after, before }) => !(after && before))
  .transform(({ after, before }) =>
    after
      ? { direction: "after" as const, marker: after }
      : before
        ? { direction: "before" as const, marker: before }
        : undefined,
  );
export type RecordsetPageCursor = NonNullable<
  z.output<typeof recordsetPageCursorSchema>
>;

export function reverseZoneFamily(zoneName: string): 4 | 6 | undefined {
  const suffix = "." + zoneName.toLowerCase().replace(/\.$/, "");
  if (suffix.endsWith(".in-addr.arpa")) return 4;
  if (suffix.endsWith(".ip6.arpa")) return 6;
}

function reverseIpv6Name(address: string) {
  // The URL parser turns IPv4-mapped addresses into hexadecimal groups.
  const host = canonicalRecordsetIpv6(address);
  if (!host) return null;
  const [head, tail] = host.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [
          ...left,
          ...Array<string>(8 - left.length - right.length).fill("0"),
          ...right,
        ];
  const digits = groups.map((group) => group.padStart(4, "0")).join("");
  return digits.split("").reverse().join(".") + ".ip6.arpa.";
}

export function resolveRecordsetName(
  value: string,
  zoneName: string,
  type?: RecordsetType,
) {
  let name = value.trim().toLowerCase();
  const storedZone = zoneName.endsWith(".") ? zoneName : `${zoneName}.`;
  const zone = storedZone.toLowerCase();
  if (!name) return null;
  const reverseFamily = type === "PTR" ? reverseZoneFamily(zone) : undefined;
  if (reverseFamily && ipv4.safeParse(name).success) {
    if (reverseFamily !== 4) return null;
    name = name.split(".").reverse().join(".") + ".in-addr.arpa.";
  } else if (reverseFamily && ipv6.safeParse(name).success) {
    const reverse = reverseFamily === 6 && reverseIpv6Name(name);
    if (!reverse) return null;
    name = reverse;
  } else if (reverseFamily && reverseZoneFamily(name) && !name.endsWith(".")) {
    name += ".";
  }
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
    !validOwnerLabels(fqdn.slice(0, -1).split("."))
  )
    return null;
  // Designate compares the owner name with the stored zone suffix literally.
  return `${fqdn.slice(0, -zone.length)}${storedZone}`;
}

export function isSrvRecordsetName(fqdn: string) {
  return srvOwnerPrefix.test(fqdn);
}

export function isZoneManagedRecordset(
  { type, name }: { type: string; name: string },
  zoneName: string,
) {
  return (
    type === "SOA" ||
    (type === "NS" &&
      name.toLowerCase().replace(/\.$/, "") ===
        zoneName.toLowerCase().replace(/\.$/, ""))
  );
}

export function recordsetOwnerError(
  name: string,
  type: RecordsetType,
  zoneName: string,
) {
  if (type === "CNAME" && name === resolveRecordsetName("@", zoneName))
    return "A CNAME cannot be created at the zone apex.";
  if (type === "SRV" && !isSrvRecordsetName(name)) return srvRecordsetNameError;
  if (isZoneManagedRecordset({ name, type }, zoneName))
    return "Use a child name. The zone's own nameservers are managed by OpenStack.";
  if (type === "NS" && name.startsWith("*."))
    return "A delegation cannot use a wildcard name.";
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

function ptrTarget(value: string) {
  const absolute = value.endsWith(".");
  const bare = absolute ? value.slice(0, -1) : value;
  return (absolute || bare.includes(".")) &&
    isBareDomain(bare) &&
    !ipv4.safeParse(bare).success
    ? bare + "."
    : null;
}

function isBareDomain(value: string) {
  return (
    value.length < MAX_ZONE_NAME &&
    value.split(".").every((label) => ownerLabel.test(label))
  );
}

function normalizeCaaProperty(tag: string, value: string) {
  if (tag === "iodef") {
    const mail = /^mailto:[A-Za-z0-9_-]+(?:\+[A-Za-z0-9_-]+)?@([^@]+)$/.exec(
      value,
    );
    if (mail) return isBareDomain(mail[1]) ? value : null;

    const web = /^(https?:\/\/)([^/?#\\\s]+)([/?#][^\\\s]*)?$/.exec(value);
    if (!web || !isBareDomain(web[2]) || !URL.canParse(value)) return null;
    const path = web[3] ?? "";
    // Designate expects a slash immediately after the HTTP(S) host.
    return path.startsWith("/") ? value : [web[1], web[2], "/", path].join("");
  }

  const [issuer, ...parameters] = value.split(";").map((part) => part.trim());
  if (!isBareDomain(issuer)) return null;
  const normalized = parameters.map((parameter) =>
    parameter.replace(/^([a-z0-9]+)[ \t]*=[ \t]*/i, "$1="),
  );
  // Designate requires an alphanumeric key and an alphanumeric start to the value.
  if (
    !normalized.every((parameter) =>
      /^[a-z0-9]+=[a-z0-9][!-~]*$/i.test(parameter),
    )
  )
    return null;
  return [issuer, ...normalized].join("; ");
}

function normalizeServiceBinding(value: string) {
  if (/[\r\n\0]/.test(value)) return null;
  const match = /^(\d{1,5})[ \t]+(\S+)(?:[ \t]+(.+))?$/.exec(value);
  if (!match) return null;
  const [, priorityText, target, paramText] = match;
  const priority = Number(priorityText);
  const bare = target.slice(0, -1);
  if (
    priority > 65_535 ||
    !target.endsWith(".") ||
    !isBareDomain(bare) ||
    ipv4.safeParse(bare).success ||
    (priority === 0 && paramText)
  )
    return null;

  const keys = new Set<string>();
  const params: string[] = [];
  for (const token of paramText?.trim().split(/[ \t]+/) ?? []) {
    const param = /^([a-z0-9-]{1,63})(?:=(?:"([^"\s]+)"|([^"\s]+)))?$/.exec(
      token,
    );
    if (!param || keys.has(param[1])) return null;
    const [, key, quoted, unquoted] = param;
    const parameterValue = quoted ?? unquoted;
    if (
      (key === "port" &&
        (parameterValue === undefined ||
          !/^\d{1,5}$/.test(parameterValue) ||
          Number(parameterValue) > 65_535)) ||
      (key === "no-default-alpn" && parameterValue !== undefined)
    )
      return null;
    keys.add(key);
    // The zone exporter adds quotes that the recordset API's validators do not accept.
    params.push(
      parameterValue === undefined ? key : `${key}=${parameterValue}`,
    );
  }
  if (keys.has("no-default-alpn") && !keys.has("alpn")) return null;
  return [priority, target, ...params].join(" ");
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
    if (type === "NS") {
      const target = absoluteTarget(value);
      return target && !ipv4.safeParse(target.slice(0, -1)).success
        ? target
        : null;
    }
    if (type === "PTR") return ptrTarget(value);
    if (isServiceBindingRecordsetType(type))
      return normalizeServiceBinding(value);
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
      const property = normalizeCaaProperty(tag, match[3] ?? match[4]);
      return property === null
        ? null
        : [Number(match[1]), tag, property].join(" ");
    }
    return value;
  });
  if (values.some((value) => value === null)) return null;
  if (
    isServiceBindingRecordsetType(type) &&
    values.length > 1 &&
    values.some((value) => value?.startsWith("0 "))
  )
    return null;
  return values as string[];
}

export function ownsEditableRecordset(
  recordset: {
    name: string;
    project_id?: string | null;
    type: string;
    managed?: boolean | null;
  },
  projectId: string,
  ownedZoneName?: string,
) {
  // Standard Designate v2 omits this flag and enforces management on writes.
  return (
    Boolean(recordset.project_id) &&
    normalizeMutationProjectId(recordset.project_id) ===
      normalizeMutationProjectId(projectId) &&
    recordsetType.safeParse(recordset.type).success &&
    (recordset.type !== "NS" ||
      (!!ownedZoneName && !isZoneManagedRecordset(recordset, ownedZoneName))) &&
    recordset.managed !== true
  );
}

export function isRecordsetType(value: string): value is RecordsetType {
  return recordsetType.safeParse(value).success;
}

export function isServiceBindingRecordsetType(type: RecordsetType) {
  return type === "HTTPS" || type === "SVCB";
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
