import "server-only";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationFailure,
  type MutationResult,
} from "@/lib/mutations";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import {
  canChangeRecordset,
  canonicalRecordsetIpv6,
  isRecordsetType,
  isZoneManagedRecordset,
  normalizeRecordsetValues,
  type RecordsetLookup,
  type RecordsetPageCursor,
  type RecordsetPageMarker,
  recordsetMutationSchema,
  recordsetOwnerError,
  resolveRecordsetName,
} from "@/lib/openstack/designate-recordset-input";
import {
  recordsetProvisioningTarget,
  type RecordsetMutationReceipt,
} from "@/lib/openstack/designate-recordset-receipts";
import {
  canChangePrimaryZone,
  canDeleteZone,
  canRefreshSecondaryZone,
  designateZoneDeletionName,
  zoneMutationSchema,
} from "@/lib/openstack/designate-zone-input";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  OpenStackConnectionError,
  OpenStackPayloadError,
  OpenStackRequestError,
  serviceVersionedPath,
} from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import type { OperationObservation } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";

const service = { serviceType: "dns", serviceName: "designate" } as const;
const uuid = z.uuid().toLowerCase();
const pageSize = 100;
const maxPages = 100;
const recordsetLookupPageSize = 10;

const zoneSchema = z.object({
  id: uuid,
  project_id: z.string().min(1),
  name: z.string().min(1),
  type: z.string(),
  email: z.string().nullish(),
  description: z.string().nullish(),
  ttl: z.number().int().nonnegative().nullish(),
  serial: z.number().int().nonnegative().nullish(),
  version: z.number().int().nonnegative().nullish(),
  status: z.string(),
  action: z.string(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});

const zoneDetailsSchema = zoneSchema.extend({
  pool_id: uuid.nullish(),
  transferred_at: z.string().nullish(),
  masters: z.array(z.string()).nullish(),
  attributes: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .nullish(),
  shared: z.boolean().nullish(),
});

const sharedZoneSchema = zoneSchema
  .pick({
    id: true,
    name: true,
    project_id: true,
    status: true,
    action: true,
    type: true,
  })
  .extend({ shared: z.boolean().nullish() });
export type IncomingDesignateZone = Omit<
  z.output<typeof sharedZoneSchema>,
  "shared"
>;

const nameserversSchema = z.object({
  nameservers: z.array(
    z.object({
      hostname: z.string().min(1),
      priority: z.number().int(),
    }),
  ),
});

const projectLimitsSchema = z
  .object({
    max_zones: z.int().nullish(),
    max_zone_recordsets: z.int().nullish(),
    max_zone_records: z.int().nullish(),
    max_recordset_records: z.int().nullish(),
    min_ttl: z.int().nonnegative().nullish(),
    max_zone_name_length: z.int().positive().nullish(),
    max_recordset_name_length: z.int().positive().nullish(),
  })
  .refine((value) => Object.values(value).some((limit) => limit !== undefined));

const recordsetSchema = z.object({
  id: uuid,
  zone_id: uuid,
  project_id: z.string().min(1).nullish(),
  name: z.string().min(1),
  type: z.string(),
  ttl: z.number().int().nonnegative().nullish(),
  status: z.string(),
  action: z.string(),
  records: z.array(z.string()),
  description: z.string().nullish(),
  version: z.number().int().nonnegative().nullish(),
  managed: z.boolean().nullish(),
});
const recordsetProvisioningSchema = recordsetSchema.pick({
  id: true, zone_id: true, project_id: true, name: true, type: true, status: true, action: true,
}).extend({ version: recordsetProvisioningTarget.shape.version });
const recordsetStatusReceipt = recordsetProvisioningTarget.extend({ recordsetId: uuid });

export type DesignateZone = z.output<typeof zoneSchema>;
export type DesignateRecordset = z.output<typeof recordsetSchema>;
export type DesignateProjectRecordset = DesignateRecordset & {
  zoneName: string;
};
export type DesignateProjectLimits = z.output<typeof projectLimitsSchema>;

export type DesignateScope = { regionId: string; projectId: string };
type Scope = DesignateScope;
type DesignateRead = (path: string) => Promise<unknown>;

export async function isDesignateAvailable({
  regionId,
  keystoneProjectToken,
}: Pick<
  Awaited<ReturnType<typeof getSession>>,
  "regionId" | "keystoneProjectToken"
>) {
  if (
    !regionId ||
    !keystoneProjectToken ||
    !isServiceEnabled(getServicePolicy(), "dns", regionId)
  ) {
    return false;
  }
  return !!(await getServiceEndpoint(
    regionId,
    service.serviceType,
    service.serviceName,
    keystoneProjectToken,
  ));
}

export async function resolveDesignate(scope: Scope) {
  const session = await getSession();
  const projectId = normalizeProjectId(session.projectId);
  if (
    !projectId ||
    projectId !== normalizeProjectId(scope.projectId) ||
    !session.regionId ||
    scope.regionId !== session.regionId
  ) {
    throw new OpenStackRequestError(
      403,
      "DNS read does not match the active project or region",
    );
  }
  if (!isServiceEnabled(getServicePolicy(), "dns", session.regionId)) {
    throw new OpenStackRequestError(404, "Designate is disabled");
  }
  if (!session.keystoneProjectToken) redirect("/auth/refresh");
  const endpoint = await getServiceEndpoint(
    scope.regionId,
    service.serviceType,
    service.serviceName,
    session.keystoneProjectToken,
  );
  if (!endpoint)
    throw new OpenStackRequestError(503, "Designate endpoint unavailable");

  const path = (value: string) => serviceVersionedPath(endpoint, "v2", value);
  return {
    endpoint,
    projectToken: session.keystoneProjectToken,
    path,
    read: ((value) =>
      openstackRequest<unknown>({
        ...service,
        regionId: scope.regionId,
        endpointOverride: endpoint,
        path: path(value),
        errorMode: "throw",
      })) satisfies DesignateRead,
  };
}

const linksSchema = z.object({ next: z.string().min(1).nullish() }).nullish();
const zonesPageSchema = z.object({
  zones: z.array(zoneSchema),
  links: linksSchema,
});
const incomingZonesPageSchema = z.object({
  zones: z.array(sharedZoneSchema),
  links: linksSchema,
});
export const zoneShareSchema = z.object({
  id: uuid,
  zone_id: uuid,
  project_id: z.string().min(1),
  target_project_id: z.string().min(1),
  created_at: z.string().nullish(),
});
export const zoneSharesPageSchema = z.object({
  shared_zones: z.array(zoneShareSchema),
  links: linksSchema,
});
const recordsetsPageSchema = z.object({
  recordsets: z.array(recordsetSchema),
  links: linksSchema,
});

function readNextMarker(next: string, path: string, seenMarkers: Set<string>) {
  // Keep requests on the scoped catalog endpoint; links only supply a marker.
  const link = URL.parse(next, `https://designate.invalid${path}`);
  const markers = link?.searchParams.getAll("marker") ?? [];
  const marker = uuid.safeParse(markers[0]);
  if (
    !link ||
    !link.pathname.replace(/\/$/, "").endsWith(path) ||
    markers.length !== 1 ||
    !marker.success ||
    seenMarkers.has(marker.data)
  ) {
    throw new OpenStackPayloadError("Invalid Designate pagination link");
  }
  seenMarkers.add(marker.data);
  return marker.data;
}

export async function readDesignateCollection<T extends { id: string }>(
  read: DesignateRead,
  path: string,
  parsePage: (payload: unknown) => { items: T[]; next?: string | null },
  filters?: URLSearchParams,
) {
  const collected = new Map<string, T>();
  const seenMarkers = new Set<string>();
  let marker: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams(filters);
    query.set("limit", String(pageSize));
    if (marker) query.set("marker", marker);
    const { items, next } = parsePage(await read(`${path}?${query}`));
    for (const item of items) collected.set(item.id, item);
    if (!next) return [...collected.values()];

    marker = readNextMarker(next, path, seenMarkers);
  }
  throw new OpenStackPayloadError(
    "Designate collection exceeded the page limit",
  );
}

export function parseZoneId(value: string) {
  const id = uuid.safeParse(value);
  if (!id.success) throw new OpenStackRequestError(404, "DNS zone not found");
  return id.data;
}

function ownsZone(zone: DesignateZone, scope: Scope) {
  return (
    normalizeProjectId(zone.project_id) === normalizeProjectId(scope.projectId)
  );
}

export function designatePreflightFailure(
  error: unknown,
  actionLabel: string,
  scope: Scope,
) {
  unstable_rethrow(error);
  if (error instanceof OpenStackRequestError)
    return mutationFailure(
      mutationErrorForStatus(error.status, actionLabel),
      scope,
    );
  return mutationFailure(
    {
      code: "service-error",
      message: "Could not verify the Designate request. No changes were sent.",
      retryable: true,
    },
    scope,
  );
}

export async function readOwnedZone(
  read: DesignateRead,
  scope: Scope,
  id: string,
) {
  const payload = await read(`/v2/zones/${id}`);
  const zone = zoneSchema.parse(payload);
  if (zone.id !== id || !ownsZone(zone, scope))
    throw new OpenStackRequestError(404, "DNS zone not found");
  return { zone, payload };
}

async function hasIncomingShare(
  read: DesignateRead,
  scope: Scope,
  zone: IncomingDesignateZone,
) {
  const query = new URLSearchParams({ target_project_id: scope.projectId });
  try {
    const data = zoneSharesPageSchema.parse(
      await read(`/v2/zones/${zone.id}/shares?${query}`),
    );
    return data.shared_zones.some(
      (share) =>
        share.zone_id === zone.id &&
        normalizeProjectId(share.project_id) ===
          normalizeProjectId(zone.project_id) &&
        normalizeProjectId(share.target_project_id) ===
          normalizeProjectId(scope.projectId),
    );
  } catch (error) {
    if (
      error instanceof OpenStackRequestError &&
      [403, 404].includes(error.status)
    )
      return false;
    throw error;
  }
}

function incomingZoneSummary({
  id,
  name,
  project_id,
  status,
  action,
  type,
}: IncomingDesignateZone): IncomingDesignateZone {
  return { id, name, project_id, status, action, type };
}

async function readIncomingZone(read: DesignateRead, scope: Scope, id: string) {
  const zone = sharedZoneSchema.parse(await read(`/v2/zones/${id}`));
  if (
    zone.id !== id ||
    ownsZone(zone, scope) ||
    !(await hasIncomingShare(read, scope, zone))
  )
    throw new OpenStackRequestError(404, "Shared DNS zone not found");
  return incomingZoneSummary(zone);
}

function readIncomingZoneCandidates(read: DesignateRead, scope: Scope) {
  return readDesignateCollection(read, "/v2/zones", (payload) => {
    const page = incomingZonesPageSchema.parse(payload);
    return {
      items: page.zones.filter(
        (zone) => zone.shared === true && !ownsZone(zone, scope),
      ),
      next: page.links?.next,
    };
  });
}

export async function listIncomingDesignateZones(scope: Scope) {
  const { read } = await resolveDesignate(scope);
  const candidates = await readIncomingZoneCandidates(read, scope);
  // The zone's shared flag is not an entitlement for the active project.
  const verified: IncomingDesignateZone[] = [];
  const batchSize = 8;
  for (let index = 0; index < candidates.length; index += batchSize) {
    const batch = candidates.slice(index, index + batchSize);
    const results = await Promise.all(
      batch.map(async (zone) =>
        (await hasIncomingShare(read, scope, zone))
          ? incomingZoneSummary(zone)
          : null,
      ),
    );
    for (const zone of results) if (zone) verified.push(zone);
  }
  return verified;
}

export async function getIncomingDesignateZone(scope: Scope, zoneId: string) {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  return readIncomingZone(read, scope, id);
}

function readOwnedZones(read: DesignateRead, scope: Scope) {
  return readDesignateCollection(read, "/v2/zones", (payload) => {
    const page = zonesPageSchema.parse(payload);
    return {
      items: page.zones.filter((zone) => ownsZone(zone, scope)),
      next: page.links?.next,
    };
  });
}

export async function listDesignateZones(scope: Scope) {
  const { read } = await resolveDesignate(scope);
  return readOwnedZones(read, scope);
}

export async function getDesignateProjectLimits(scope: Scope) {
  const { read } = await resolveDesignate(scope);
  return projectLimitsSchema.parse(await read("/v2/limits"));
}

export async function getDesignateZone(scope: Scope, zoneId: string) {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  const { payload } = await readOwnedZone(read, scope, id);
  return zoneDetailsSchema.parse(payload);
}

async function readDesignateZoneStatus(
  scope: Scope,
  zoneId: unknown,
  deletion?: { name: unknown },
): Promise<MutationResult<OperationObservation>> {
  const id = uuid.safeParse(zoneId);
  const parsedName = deletion ? designateZoneDeletionName.safeParse(deletion.name) : undefined;
  if (!id.success || (parsedName && !parsedName.success)) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: deletion ? "Invalid DNS zone deletion reference." : "Invalid zone ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  if (!isServiceEnabled(getServicePolicy(), "dns", active.regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "DNS is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  const action = deletion ? "deletion" : "creation";
  const deleteName = parsedName?.data;
  const checked = (data: OperationObservation) => mutationSuccess({
    data, message: `DNS zone ${action} status checked.`, scope: active,
  });
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify the DNS zone in this project.", retryable: false,
  }, active);
  try {
    const { read } = await resolveDesignate(active);
    if (!deleteName) {
      const { zone } = await readOwnedZone(read, active, id.data);
      if (zone.status === "ACTIVE" && zone.action === "NONE") return checked("succeeded");
      return checked(zone.status === "ERROR" && zone.action === "CREATE" ? "failed" : "pending");
    }

    let response: unknown;
    try {
      response = await read(`/v2/zones/${id.data}`);
    } catch (error) {
      // Only a service 404 can trigger the inventory check, not an ownership mismatch.
      if (!(error instanceof OpenStackRequestError) || error.status !== 404) throw error;
      const expectedName = deleteName.toLowerCase();
      const zones = await readDesignateCollection(read, "/v2/zones", (payload) => {
        const page = zonesPageSchema.parse(payload);
        if (page.zones.some((zone) => zone.name.toLowerCase() !== expectedName))
          throw new OpenStackPayloadError("Designate returned a zone outside the name filter");
        return { items: page.zones, next: page.links?.next };
      }, new URLSearchParams({ name: deleteName }));
      // A replacement may reuse the same name. Only the original UUID matters.
      const present = zones.find((zone) => zone.id === id.data);
      if (present && !ownsZone(present, active)) return notVerified();
      return checked(present ? "pending" : "succeeded");
    }

    const zone = zoneSchema.parse(response);
    if (zone.id !== id.data || !ownsZone(zone, active) ||
        zone.name.toLowerCase() !== deleteName.toLowerCase()) return notVerified();
    if (zone.status === "DELETED" && zone.action === "NONE") return checked("succeeded");
    return checked(zone.status === "ERROR" && zone.action === "DELETE" ? "failed" : "pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    const forbidden = status === 403 || (Boolean(deletion) && status === 401);
    return mutationFailure(
      {
        code: forbidden ? "permission-denied" : "service-unavailable",
        message: `Could not verify DNS zone ${action} status.`,
        retryable: !forbidden && (!deletion || error instanceof OpenStackConnectionError ||
          status === 404 || status === 408 || status === 429 || (status !== undefined && status >= 500)),
      },
      active,
    );
  }
}

export async function getDesignateZoneCreateStatus(scope: Scope, zoneId: unknown) {
  return readDesignateZoneStatus(scope, zoneId);
}

export async function getDesignateZoneDeleteStatus(scope: Scope, zoneId: unknown, name: unknown) {
  return readDesignateZoneStatus(scope, zoneId, { name });
}

export async function getDesignateRecordsetStatus(
  scope: Scope,
  input: unknown,
): Promise<MutationResult<OperationObservation>> {
  const parsed = recordsetStatusReceipt.safeParse(input);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Invalid recordset change receipt.", retryable: false,
  }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = { ...guarded.context.scope, regionId: guarded.context.scope.regionId! };
  if (!isServiceEnabled(getServicePolicy(), "dns", active.regionId)) return mutationFailure({
    code: "service-unavailable", message: "DNS is unavailable.", retryable: false,
  }, active);

  const { zoneId, zoneAccess, recordsetId, version, operation } = parsed.data;
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not match this recordset change.", retryable: false,
  }, active);
  try {
    const { read } = await resolveDesignate(active);
    if (zoneAccess === "shared") await readIncomingZone(read, active, zoneId);
    else await readOwnedZone(read, active, zoneId);
    const record = recordsetProvisioningSchema.safeParse(
      await read(`/v2/zones/${zoneId}/recordsets/${recordsetId}`),
    ).data;
    if (!record || record.id !== recordsetId || record.zone_id !== zoneId ||
        normalizeProjectId(record.project_id) !== normalizeProjectId(active.projectId) ||
        record.version > version || record.action === "DELETE")
      return notVerified();

    let data: OperationObservation = "pending";
    if (record.version === version) {
      if (record.status === "ACTIVE" && record.action === "NONE") data = "succeeded";
      if (record.status === "ERROR" && record.action === operation.toUpperCase()) data = "failed";
    }
    return mutationSuccess({ data, scope: active, message: "DNS recordset status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const forbidden = error instanceof OpenStackRequestError && error.status === 403;
    return mutationFailure({
      code: forbidden ? "permission-denied" : "service-unavailable",
      message: "Could not verify DNS recordset status.",
      retryable: !forbidden,
    }, active);
  }
}

export async function listDesignateZoneNameservers(
  scope: Scope,
  zoneId: string,
) {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  await readOwnedZone(read, scope, id);
  const { nameservers } = nameserversSchema.parse(
    await read(`/v2/zones/${id}/nameservers`),
  );
  return nameservers.sort((a, b) => a.priority - b.priority);
}

function readZoneRecordsets(read: DesignateRead, id: string) {
  return readDesignateCollection(
    read,
    `/v2/zones/${id}/recordsets`,
    (payload) => {
      const page = recordsetsPageSchema.parse(payload);
      if (page.recordsets.some(({ zone_id }) => zone_id !== id)) {
        throw new OpenStackPayloadError(
          "Designate returned a recordset from another zone",
        );
      }
      return { items: page.recordsets, next: page.links?.next };
    },
  );
}

export async function listDesignateRecordsets(scope: Scope, zoneId: string) {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  await readOwnedZone(read, scope, id);
  return readZoneRecordsets(read, id);
}

export async function listIncomingDesignateZoneRecordsets(
  scope: Scope,
  zoneId: string,
) {
  const id = parseZoneId(zoneId);
  const { read } = await resolveDesignate(scope);
  const zone = await readIncomingZone(read, scope, id);
  return { zone, recordsets: await readZoneRecordsets(read, id) };
}

export class DesignateRecordsetCursorError extends Error {}

export async function resolveDesignateRecordsetLookup(scope: Scope) {
  const { read } = await resolveDesignate(scope);
  let zones: Promise<Map<string, DesignateZone>> | undefined;
  const getZones = () =>
    (zones ??= readOwnedZones(read, scope).then(
      (items) => new Map(items.map((zone) => [zone.id, zone])),
    ));
  return {
    getZones,
    lookup: (filters: RecordsetLookup, cursor?: RecordsetPageCursor) =>
      lookupProjectRecordsets(read, getZones, scope, filters, cursor),
  };
}

export async function lookupDesignateRecordsets(
  scope: Scope,
  filters: RecordsetLookup,
  cursor?: RecordsetPageCursor,
) {
  const { lookup } = await resolveDesignateRecordsetLookup(scope);
  return lookup(filters, cursor);
}

function recordsetSearch(filters: RecordsetLookup, backwards: boolean) {
  const { address, name, type } = filters;
  const contains = filters.nameMatch === "contains";
  const status = filters.status === "all" ? undefined : filters.status;
  const ipv6Lookup = address?.includes(":") ?? false;
  const recordType = address ? (ipv6Lookup ? "AAAA" : "A") : type;
  const nativeAddress = address && !ipv6Lookup ? address : undefined;
  // The upstream status and data predicates apply to the same member record.
  const nativeStatus =
    !nativeAddress && (status === "PENDING" || status === "ERROR")
      ? status
      : undefined;
  const query = new URLSearchParams({
    limit: String(
      ipv6Lookup || status ? pageSize : recordsetLookupPageSize + 1,
    ),
    sort_key: "name",
    sort_dir: backwards ? "desc" : "asc",
  });
  if (name) query.set("name", contains ? `*${name}*` : name);
  if (recordType !== "all") query.set("type", recordType);
  // Designate filters on stored text. Equivalent IPv6 spellings require comparing AAAA values locally.
  if (nativeAddress) query.set("data", nativeAddress);
  if (nativeStatus) query.set("status", nativeStatus);

  // Treat name fragments literally even when a backend's LIKE filter treats
  // underscores as wildcards. Status is evaluated at the recordset level.
  const matches = (recordset: DesignateRecordset) =>
    (!name ||
      (contains
        ? recordset.name.toLowerCase().includes(name)
        : recordset.name.toLowerCase() === name)) &&
    (recordType === "all" || recordset.type === recordType) &&
    (!status || recordset.status.toUpperCase() === status) &&
    (!address ||
      recordset.records.some(
        (value) =>
          (ipv6Lookup ? canonicalRecordsetIpv6(value) : value) === address,
      ));
  return { query, matches, nativeStatus };
}

function isRecordsetAccessError(error: unknown) {
  return (
    error instanceof OpenStackRequestError && [403, 404].includes(error.status)
  );
}

async function verifyRecordsetMarker(
  read: DesignateRead,
  { zoneId, id }: RecordsetPageMarker,
  matches: (recordset: DesignateRecordset) => boolean,
) {
  let boundary;
  try {
    boundary = recordsetSchema.parse(
      await read(`/v2/zones/${zoneId}/recordsets/${id}`),
    );
  } catch (error) {
    if (isRecordsetAccessError(error)) {
      throw new DesignateRecordsetCursorError();
    }
    throw error;
  }
  if (boundary.id !== id || boundary.zone_id !== zoneId || !matches(boundary))
    throw new DesignateRecordsetCursorError();
}

async function* readRecordsetPages(
  read: DesignateRead,
  path: string,
  search: ReturnType<typeof recordsetSearch>,
  startMarker?: string,
  budget = { remaining: maxPages },
) {
  const query = new URLSearchParams(search.query);
  let marker = startMarker;
  const seenMarkers = new Set(marker ? [marker] : []);
  for (let firstPage = true; budget.remaining > 0; firstPage = false) {
    budget.remaining--;
    if (marker) query.set("marker", marker);
    let payload;
    try {
      payload = await read(`${path}?${query}`);
    } catch (error) {
      if (
        startMarker &&
        firstPage &&
        error instanceof OpenStackRequestError &&
        [400, 404].includes(error.status)
      ) {
        throw new DesignateRecordsetCursorError();
      }
      throw error;
    }
    const page = recordsetsPageSchema.parse(payload);
    yield page.recordsets;
    // A member-status query can collapse multiple matching records into one
    // recordset, leaving a short page with no next link even when more exist.
    const lastJoinedId = search.nativeStatus
      ? page.recordsets.at(-1)?.id
      : undefined;
    if (!page.links?.next && !lastJoinedId) return;
    if (page.links?.next) {
      marker = readNextMarker(page.links.next, path, seenMarkers);
    } else if (lastJoinedId && !seenMarkers.has(lastJoinedId)) {
      marker = lastJoinedId;
      seenMarkers.add(marker);
    } else {
      throw new OpenStackPayloadError(
        "Invalid Designate recordset pagination marker",
      );
    }
  }
  throw new OpenStackPayloadError(
    "Designate recordset lookup exceeded the page limit",
  );
}

function recordsetPage(
  results: Map<string, DesignateProjectRecordset>,
  cursor?: RecordsetPageCursor,
) {
  const backwards = cursor?.direction === "before";
  const hasMore = results.size > recordsetLookupPageSize;
  const recordsets = [...results.values()].slice(0, recordsetLookupPageSize);
  if (backwards) recordsets.reverse();
  const first = recordsets[0];
  const last = recordsets.at(-1);
  return {
    recordsets,
    previous:
      (backwards ? hasMore : cursor) && first
        ? { zoneId: first.zone_id, id: first.id }
        : undefined,
    next:
      (backwards || hasMore) && last
        ? { zoneId: last.zone_id, id: last.id }
        : undefined,
  };
}

async function lookupProjectRecordsets(
  read: DesignateRead,
  getZones: () => Promise<Map<string, DesignateZone>>,
  scope: Scope,
  filters: RecordsetLookup,
  cursor?: RecordsetPageCursor,
) {
  const search = recordsetSearch(filters, cursor?.direction === "before");
  const projectId = normalizeProjectId(scope.projectId);
  const matches = (recordset: DesignateRecordset) =>
    normalizeProjectId(recordset.project_id) === projectId &&
    search.matches(recordset);
  if (cursor) {
    if (!(await getZones()).has(cursor.marker.zoneId))
      throw new DesignateRecordsetCursorError();
    await verifyRecordsetMarker(read, cursor.marker, matches);
  }
  const results = new Map<string, DesignateProjectRecordset>();
  for await (const page of readRecordsetPages(
    read,
    "/v2/recordsets",
    search,
    cursor?.marker.id,
  )) {
    for (const recordset of page) {
      if (recordset.id === cursor?.marker.id || !matches(recordset)) continue;
      const zoneName = (await getZones()).get(recordset.zone_id)?.name;
      if (zoneName) results.set(recordset.id, { ...recordset, zoneName });
      if (results.size > recordsetLookupPageSize)
        return recordsetPage(results, cursor);
    }
  }
  return recordsetPage(results, cursor);
}

function nameInZone(recordName: string, zoneName: string) {
  const apex = zoneName.toLowerCase().replace(/\.$/, "") + ".";
  return recordName === apex || recordName.endsWith(`.${apex}`);
}

export async function lookupSharedDesignateRecordsets(
  scope: Scope,
  filters: RecordsetLookup,
  cursor?: RecordsetPageCursor,
) {
  const { read } = await resolveDesignate(scope);
  const backwards = cursor?.direction === "before";
  const search = recordsetSearch(filters, backwards);
  const zones = (await readIncomingZoneCandidates(read, scope))
    .filter(
      (zone) =>
        !filters.name ||
        filters.nameMatch === "contains" ||
        nameInZone(filters.name, zone.name),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (backwards) zones.reverse();
  const start = cursor
    ? zones.findIndex(({ id }) => id === cursor.marker.zoneId)
    : 0;
  if (start < 0) throw new DesignateRecordsetCursorError();

  const budget = { remaining: maxPages };
  const results = new Map<string, DesignateProjectRecordset>();
  // Markers are local to a zone. Scan zones in name order and resume within
  // the cursor's zone before moving to the next one.
  for (const zone of zones.slice(start)) {
    const boundary =
      cursor?.marker.zoneId === zone.id ? cursor.marker : undefined;
    if (!(await hasIncomingShare(read, scope, zone))) {
      if (boundary) throw new DesignateRecordsetCursorError();
      continue;
    }
    if (boundary) await verifyRecordsetMarker(read, boundary, search.matches);
    const matches = new Map<string, DesignateProjectRecordset>();
    try {
      for await (const page of readRecordsetPages(
        read,
        `/v2/zones/${zone.id}/recordsets`,
        search,
        boundary?.id,
        budget,
      )) {
        if (page.some(({ zone_id }) => zone_id !== zone.id))
          throw new OpenStackPayloadError(
            "Designate returned a recordset from another zone",
          );
        for (const recordset of page) {
          if (recordset.id === boundary?.id || !search.matches(recordset))
            continue;
          matches.set(recordset.id, { ...recordset, zoneName: zone.name });
          if (results.size + matches.size > recordsetLookupPageSize) break;
        }
        if (results.size + matches.size > recordsetLookupPageSize) break;
      }
    } catch (error) {
      if (!isRecordsetAccessError(error)) throw error;
      if (boundary) throw new DesignateRecordsetCursorError();
      continue;
    }
    for (const [id, recordset] of matches) results.set(id, recordset);
    if (results.size > recordsetLookupPageSize) break;
  }
  return recordsetPage(results, cursor);
}

const zoneOperations = {
  create: ["POST", "create this DNS zone", "Zone creation requested."],
  "create-secondary": [
    "POST",
    "create this secondary DNS zone",
    "Secondary zone creation requested.",
  ],
  update: ["PATCH", "update this DNS zone", "Zone update requested."],
  delete: ["DELETE", "delete this DNS zone", "Zone deletion requested."],
  "refresh-secondary": [
    "POST",
    "check for an upstream DNS zone transfer",
    "Transfer check requested.",
  ],
} as const;

export async function mutateDesignateZone(
  scope: Scope,
  input: unknown,
): Promise<MutationResult<{ id: string; name: string } | null>> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const parsed = zoneMutationSchema.safeParse(input);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message:
          parsed.error.issues[0]?.message ?? "Review the DNS zone settings.",
        retryable: false,
      },
      active,
    );
  }
  const value = parsed.data;
  const creating =
    value.operation === "create" || value.operation === "create-secondary";
  const [method, actionLabel, successMessage] = zoneOperations[value.operation];
  const id = "zoneId" in value ? value.zoneId : undefined;
  const conflict = (message: string) =>
    mutationFailure({ code: "conflict", message, retryable: true }, active);
  let connection;
  let deletionTarget: { id: string; name: string } | null = null;
  try {
    connection = await resolveDesignate(active);
    if (id) {
      const { zone, payload } = await readOwnedZone(
        connection.read,
        active,
        id,
      );
      if (
        (value.operation === "update" && zone.type !== "PRIMARY") ||
        (value.operation === "delete" &&
          zone.type !== "PRIMARY" &&
          zone.type !== "SECONDARY") ||
        (value.operation === "refresh-secondary" &&
          (zone.type !== "SECONDARY" ||
            !zoneDetailsSchema.parse(payload).masters?.length))
      ) {
        return mutationFailure(
          {
            code: "validation-failed",
            message:
              value.operation === "refresh-secondary"
                ? "Only secondary zones with configured primary servers can be refreshed."
                : "This action is not available for this zone type.",
            retryable: false,
          },
          active,
        );
      }
      const ready =
        value.operation === "delete"
          ? canDeleteZone(zone)
          : value.operation === "refresh-secondary"
            ? canRefreshSecondaryZone(zone)
            : canChangePrimaryZone(zone, "update");
      if (!ready) {
        return conflict(
          "This zone is not ready for that action. Refresh and try again.",
        );
      }
      if (
        value.operation === "update" &&
        value.version != null &&
        zone.version != null &&
        zone.version !== value.version
      ) {
        return conflict(
          "This zone changed while the form was open. Reopen the form and review the current settings.",
        );
      }
      if (value.operation === "delete" && value.confirmation !== zone.name) {
        return mutationFailure(
          {
            code: "validation-failed",
            message: "Enter the exact DNS zone name to confirm deletion.",
            retryable: false,
          },
          active,
        );
      }
      if (value.operation === "delete") {
        deletionTarget = { id: zone.id, name: zone.name };
      }
    }
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, active);
  }

  const body = creating
    ? {
        ...value.fields,
        type: value.operation === "create" ? "PRIMARY" : "SECONDARY",
      }
    : value.operation === "update"
      ? value.fields
      : undefined;
  return executeOpenStackMutation({
    ...service,
    scope: active,
    method,
    actionLabel,
    successMessage,
    endpointOverride: connection.endpoint,
    path: connection.path(
      id
        ? `/v2/zones/${id}${value.operation === "refresh-secondary" ? "/tasks/xfr" : ""}`
        : "/v2/zones",
    ),
    body,
    invalidates: ["/dns", "/dns/zones", ...(id ? [`/dns/zones/${id}`] : [])],
    ...(value.operation === "delete"
      ? { removedResource: { kind: "dns-zone", id: value.zoneId } as const }
      : {}),
    transform: (payload) => {
      if (!creating) return deletionTarget;
      const zone = zoneSchema.parse(payload);
      if (!ownsZone(zone, active))
        throw new OpenStackPayloadError(
          "Designate returned a zone owned by another project",
        );
      const expectedType =
        value.operation === "create" ? "PRIMARY" : "SECONDARY";
      if (
        zone.type !== expectedType ||
        zone.name.toLowerCase() !== value.fields.name.toLowerCase()
      ) {
        throw new OpenStackPayloadError(
          "Designate did not return the requested zone",
        );
      }
      return { id: zone.id, name: zone.name };
    },
  });
}

const recordsetOperations = {
  create: [
    "POST",
    "create this DNS recordset",
    "Recordset creation requested.",
  ],
  update: ["PUT", "edit this DNS recordset", "Recordset update requested."],
  delete: [
    "DELETE",
    "delete this DNS recordset",
    "Recordset deletion requested.",
  ],
} as const;

const managedRecordsetMessage =
  "This recordset is managed by OpenStack and cannot be edited or deleted here.";

const managedRecordsetRejections = {
  update: "Managed records may not be updated",
  delete: "Managed records may not be deleted",
} as const;

export async function mutateDesignateRecordset(
  scope: Scope,
  zoneId: string,
  input: unknown,
  {
    zoneAccess = "owned",
    verifyRecordset,
  }: {
    zoneAccess?: "owned" | "shared";
    verifyRecordset?: (
      recordset: DesignateRecordset,
    ) => Promise<MutationFailure | null>;
  } = {},
): Promise<MutationResult<RecordsetMutationReceipt | null>> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const invalid = (message: string) =>
    mutationFailure(
      { code: "validation-failed", message, retryable: false },
      active,
    );
  const conflict = (message: string) =>
    mutationFailure({ code: "conflict", message, retryable: true }, active);
  const parent = uuid.safeParse(zoneId);
  if (!parent.success) return invalid("Select a valid DNS zone.");
  const parsed = recordsetMutationSchema.safeParse(input);
  if (!parsed.success)
    return invalid(
      parsed.error.issues[0]?.message ?? "Review the recordset settings.",
    );

  const value = parsed.data;
  const [method, actionLabel, successMessage] =
    recordsetOperations[value.operation];
  const zonePath = `/v2/zones/${parent.data}/recordsets`;
  const path =
    value.operation === "create"
      ? zonePath
      : `${zonePath}/${value.recordsetId}`;
  let connection;
  let body: Record<string, unknown> | undefined;
  let previousVersion: number | null | undefined;
  let original: Pick<DesignateRecordset, "name" | "type"> | undefined;
  try {
    connection = await resolveDesignate(active);
    const zone =
      zoneAccess === "shared"
        ? await readIncomingZone(connection.read, active, parent.data)
        : (await readOwnedZone(connection.read, active, parent.data)).zone;
    if (zone.type !== "PRIMARY")
      return invalid("Only primary zone recordsets can be changed here.");
    if (!canChangePrimaryZone(zone, "update"))
      return conflict(
        "The DNS zone is not ready for changes. Refresh and try again.",
      );

    if (value.operation === "create") {
      const { name, type, records, ...settings } = value.fields;
      if (type === "NS" && zoneAccess === "shared")
        return invalid("Create delegation records in a zone you own.");
      const fqdn = resolveRecordsetName(name, zone.name, type);
      if (!fqdn)
        return invalid("Enter a valid recordset name within this zone.");
      const nameError = recordsetOwnerError(fqdn, type, zone.name);
      if (nameError) return invalid(nameError);
      const normalized = normalizeRecordsetValues(type, records);
      if (!normalized)
        return invalid(`Enter valid ${type} values, one per line.`);
      body = { ...settings, name: fqdn, type, records: normalized };
    } else {
      const recordset = recordsetSchema.parse(await connection.read(path));
      original = recordset;
      previousVersion = recordset.version;
      if (
        recordset.id !== value.recordsetId ||
        recordset.zone_id !== parent.data ||
        !recordset.project_id ||
        normalizeProjectId(recordset.project_id) !==
          normalizeProjectId(active.projectId)
      )
        return mutationFailure(
          mutationErrorForStatus(404, actionLabel),
          active,
        );
      if (
        recordset.managed === true ||
        isZoneManagedRecordset(recordset, zone.name)
      )
        return invalid(managedRecordsetMessage);
      if (
        !isRecordsetType(recordset.type) ||
        (recordset.type === "NS" && zoneAccess === "shared")
      )
        return invalid("This kind of recordset is read-only.");
      if (!canChangeRecordset(recordset, value.operation))
        return conflict(
          "This recordset is not ready for changes. Refresh and try again.",
        );
      if (
        value.version != null &&
        recordset.version != null &&
        value.version !== recordset.version
      )
        return conflict(
          "This recordset changed. Reopen the dialog and review the current values.",
        );
      if (value.operation === "update") {
        const { records, ...settings } = value.fields;
        const normalized =
          records && normalizeRecordsetValues(recordset.type, records);
        if (normalized === null)
          return invalid(`Enter valid ${recordset.type} values, one per line.`);
        body = { ...settings, records: normalized };
      }
      if (verifyRecordset) {
        const failure = await verifyRecordset(recordset);
        if (failure) return failure;
      }
    }
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, active);
  }

  const result = await executeOpenStackMutation<RecordsetMutationReceipt | null>({
    ...service,
    scope: active,
    method,
    actionLabel,
    successMessage,
    endpointOverride: connection.endpoint,
    path: connection.path(path),
    body,
    invalidates: [
      `/dns/${zoneAccess === "shared" ? "shared-zones" : "zones"}/${parent.data}`,
    ],
    transform: (payload, status) => {
      const record = recordsetProvisioningSchema.safeParse(payload).data;
      if (!record || record.zone_id !== parent.data ||
          normalizeProjectId(record.project_id) !== normalizeProjectId(active.projectId))
        return null;
      if (value.operation === "delete") {
        // Designate returns the removed storage record with DNS publication still pending.
        if (status !== 202 || record.action !== "DELETE" || record.status !== "PENDING" ||
            record.id !== value.recordsetId || !original ||
            record.name.toLowerCase() !== original.name.toLowerCase() || record.type !== original.type ||
            (previousVersion != null && record.version < previousVersion)) return null;
        return { recordsetId: record.id, name: record.name, zoneId: parent.data, zoneAccess, operation: "delete" };
      }
      if (value.operation === "create"
        ? record.name.toLowerCase() !== body?.name || record.type !== body?.type
        : record.id !== value.recordsetId || (previousVersion != null && record.version <= previousVersion))
        return null;
      return {
        recordsetId: record.id, name: record.name, zoneId: parent.data, zoneAccess,
        operation: value.operation, version: record.version,
      };
    },
  });
  if (
    value.operation !== "create" &&
    !result.ok &&
    result.error.status === 400 &&
    result.error.message === managedRecordsetRejections[value.operation]
  ) {
    return {
      ...result,
      error: { ...result.error, message: managedRecordsetMessage },
    };
  }
  return result;
}
