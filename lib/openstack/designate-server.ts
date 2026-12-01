import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
} from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";

const service = { serviceType: "dns", serviceName: "designate" } as const;
const uuid = z.uuid().toLowerCase();
const pageSize = 100;
const maxPages = 100;

const zoneSchema = z.object({
  id: uuid,
  project_id: z.string().min(1),
  name: z.string().min(1),
  type: z.string(),
  email: z.string().nullish(),
  description: z.string().nullish(),
  ttl: z.number().int().nonnegative().nullish(),
  serial: z.number().int().nonnegative().nullish(),
  status: z.string(),
  action: z.string(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});

const zoneDetailsSchema = zoneSchema.extend({
  pool_id: uuid.nullish(),
  version: z.number().int().nonnegative().nullish(),
  transferred_at: z.string().nullish(),
  masters: z.array(z.string()).nullish(),
  attributes: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .nullish(),
  shared: z.boolean().nullish(),
});

const nameserversSchema = z.object({
  nameservers: z.array(
    z.object({
      hostname: z.string().min(1),
      priority: z.number().int(),
    }),
  ),
});

const recordsetSchema = z.object({
  id: uuid,
  zone_id: uuid,
  name: z.string().min(1),
  type: z.string(),
  ttl: z.number().int().nonnegative().nullish(),
  status: z.string(),
  action: z.string(),
  records: z.array(z.string()),
  description: z.string().nullish(),
});

export type DesignateZone = z.output<typeof zoneSchema>;
export type DesignateRecordset = z.output<typeof recordsetSchema>;

type Scope = { regionId: string; projectId: string };
type DesignateRead = (path: string) => Promise<unknown>;

async function openDesignate(scope: Scope): Promise<DesignateRead> {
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

  const endpointPath = new URL(endpoint).pathname.replace(/\/+$/, "");
  const hasVersion = endpointPath.endsWith("/v2");
  return (path) =>
    openstackRequest<unknown>({
      ...service,
      regionId: scope.regionId,
      endpointOverride: endpoint,
      path: hasVersion ? path.slice(3) : path,
      errorMode: "throw",
    });
}

const linksSchema = z.object({ next: z.string().min(1).nullish() }).nullish();
const zonesPageSchema = z.object({
  zones: z.array(zoneSchema),
  links: linksSchema,
});
const recordsetsPageSchema = z.object({
  recordsets: z.array(recordsetSchema),
  links: linksSchema,
});

async function readCollection<T extends { id: string }>(
  read: DesignateRead,
  path: string,
  parsePage: (payload: unknown) => { items: T[]; next?: string | null },
) {
  const collected = new Map<string, T>();
  const seenMarkers = new Set<string>();
  let marker: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ limit: String(pageSize) });
    if (marker) query.set("marker", marker);
    const { items, next } = parsePage(await read(`${path}?${query}`));
    for (const item of items) collected.set(item.id, item);
    if (!next) return [...collected.values()];

    // Keep requests on the scoped catalog endpoint; links only supply a marker.
    const link = URL.parse(next, `https://designate.invalid${path}`);
    const markers = link?.searchParams.getAll("marker") ?? [];
    const nextMarker = uuid.safeParse(markers[0]);
    if (
      !link ||
      !link.pathname.replace(/\/$/, "").endsWith(path) ||
      markers.length !== 1 ||
      !nextMarker.success ||
      seenMarkers.has(nextMarker.data)
    ) {
      throw new OpenStackPayloadError("Invalid Designate pagination link");
    }
    marker = nextMarker.data;
    seenMarkers.add(marker);
  }
  throw new OpenStackPayloadError(
    "Designate collection exceeded the page limit",
  );
}

function parseZoneId(value: string) {
  const id = uuid.safeParse(value);
  if (!id.success) throw new OpenStackRequestError(404, "DNS zone not found");
  return id.data;
}

function ownsZone(zone: DesignateZone, scope: Scope) {
  return (
    normalizeProjectId(zone.project_id) === normalizeProjectId(scope.projectId)
  );
}

async function readOwnedZone(read: DesignateRead, scope: Scope, id: string) {
  const payload = await read(`/v2/zones/${id}`);
  const zone = zoneSchema.parse(payload);
  if (zone.id !== id || !ownsZone(zone, scope))
    throw new OpenStackRequestError(404, "DNS zone not found");
  return payload;
}

export async function listDesignateZones(scope: Scope) {
  const read = await openDesignate(scope);
  return readCollection(read, "/v2/zones", (payload) => {
    const page = zonesPageSchema.parse(payload);
    return {
      items: page.zones.filter((zone) => ownsZone(zone, scope)),
      next: page.links?.next,
    };
  });
}

export async function getDesignateZone(scope: Scope, zoneId: string) {
  const id = parseZoneId(zoneId);
  return zoneDetailsSchema.parse(
    await readOwnedZone(await openDesignate(scope), scope, id),
  );
}

export async function listDesignateZoneNameservers(
  scope: Scope,
  zoneId: string,
) {
  const id = parseZoneId(zoneId);
  const read = await openDesignate(scope);
  await readOwnedZone(read, scope, id);
  const { nameservers } = nameserversSchema.parse(
    await read(`/v2/zones/${id}/nameservers`),
  );
  return nameservers.sort((a, b) => a.priority - b.priority);
}

export async function listDesignateRecordsets(scope: Scope, zoneId: string) {
  const id = parseZoneId(zoneId);
  const read = await openDesignate(scope);
  await readOwnedZone(read, scope, id);
  return readCollection(read, `/v2/zones/${id}/recordsets`, (payload) => {
    const page = recordsetsPageSchema.parse(payload);
    if (page.recordsets.some(({ zone_id }) => zone_id !== id)) {
      throw new OpenStackPayloadError(
        "Designate returned a recordset from another zone",
      );
    }
    return { items: page.recordsets, next: page.links?.next };
  });
}
