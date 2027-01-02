"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";
import { parseAttachmentPickerSearch } from "./attachment-picker-search";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import type { NovaServerPage } from "./nova-server-pages";
import type { Server } from "@/types/openstack";

const collectionPath = "/servers/detail";
const pageSize = 50;
const uuid = z.uuid().toLowerCase();
const serverScopeSchema = z.object({
  id: uuid,
  tenant_id: z.string(),
  status: z.string(),
});
const serverSchema = z.custom<Server>(
  (value) => serverScopeSchema.safeParse(value).success,
);
const payloadSchema = z.object({
  servers: z.array(serverSchema),
  servers_links: z
    .array(z.object({ rel: z.string(), href: z.string() }))
    .nullish(),
});

function cursorSignature(regionId: string, projectId: string, marker: string, name?: string) {
  const secret = process.env.SUNRISE_SESSION_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("Missing session configuration for Compute pagination.");
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "sunrise-nova-server-page-v1",
        regionId,
        projectId,
        marker,
        ...(name === undefined ? [] : [name]),
      ]),
    )
    .digest();
}

async function requireNovaPageScope(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  const session = await getSession();
  const owner = normalizeProjectId(session.projectId);
  if (
    !session.regionId ||
    session.regionId !== regionId ||
    !owner ||
    typeof projectId !== "string" ||
    owner !== normalizeProjectId(projectId)
  ) {
    throw new Error(
      "Instance lookup does not match the active project and region.",
    );
  }
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    throw new Error("Compute is unavailable in this region.");
  }
  return { regionId, owner };
}

async function readNovaServer(regionId: string, path: string) {
  return openstackRequest<unknown>({
    regionId,
    serviceType: "compute",
    serviceName: "nova",
    path,
    apiVersion: "compute 2.79",
    errorMode: "throw",
  });
}

async function readProjectNovaServerPage(
  { regionId, owner }: Awaited<ReturnType<typeof requireNovaPageScope>>,
  cursor?: string,
  name?: string,
): Promise<NovaServerPage> {
  const query = new URLSearchParams([
    ["limit", String(pageSize)],
    ["sort_key", "created_at"],
    ["sort_key", "uuid"],
    ["sort_dir", "desc"],
    ["sort_dir", "desc"],
  ]);
  // Nova interprets the name filter as a regular expression.
  if (name !== undefined)
    query.set("name", "^" + name.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + "$");
  let marker: string | undefined;
  if (cursor !== undefined) {
    const parts =
      typeof cursor === "string" && cursor.length === 80
        ? cursor.match(/^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/)
        : null;
    const parsedMarker = uuid.safeParse(parts?.[1]);
    if (!parts || !parsedMarker.success) {
      throw new Error("Invalid Compute page cursor.");
    }
    marker = parsedMarker.data;
    // Nova can resolve markers outside the current project. Only send cursors
    // that Sunrise issued from an owned row in the same project and region.
    const signature = Buffer.from(parts[2], "base64url");
    const expected = cursorSignature(regionId, owner, marker, name);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(signature, expected)
    ) {
      throw new Error("Invalid Compute page cursor.");
    }
    query.set("marker", marker);
  }

  const payload = payloadSchema.parse(
    await readNovaServer(regionId, `${collectionPath}?${query}`),
  );
  const seen = new Set<string>();
  const servers = payload.servers.filter(({ id, tenant_id, name: serverName }) => {
    const key = id.toLowerCase();
    if (normalizeProjectId(tenant_id) !== owner || seen.has(key) ||
      (name !== undefined && name !== serverName)) return false;
    seen.add(key);
    return true;
  });
  const next = payload.servers_links?.filter(({ rel }) => rel === "next") ?? [];
  if (!next.length) return { servers, nextCursor: null };

  // The link only supplies a marker. Requests stay on the scoped Nova endpoint.
  const link = URL.parse(next[0].href, `https://nova.invalid${collectionPath}`);
  const markers = link?.searchParams.getAll("marker") ?? [];
  const last = payload.servers.at(-1);
  const nextMarker = uuid.safeParse(markers[0]);
  if (
    next.length !== 1 ||
    !link?.pathname.endsWith(collectionPath) ||
    markers.length !== 1 ||
    !nextMarker.success ||
    last?.id.toLowerCase() !== nextMarker.data ||
    normalizeProjectId(last.tenant_id) !== owner ||
    nextMarker.data === marker
  ) {
    throw new OpenStackPayloadError("Invalid Compute server page link.");
  }
  const signature = cursorSignature(regionId, owner, nextMarker.data, name);
  return {
    servers,
    nextCursor: `${nextMarker.data}.${signature.toString("base64url")}`,
  };
}

export async function listProjectNovaServerPage(
  regionId: string | undefined,
  projectId: string | undefined,
  cursor?: string,
): Promise<NovaServerPage> {
  return readProjectNovaServerPage(await requireNovaPageScope(regionId, projectId), cursor);
}

export async function listNovaAttachmentInstancePage(
  regionId: string,
  projectId: string,
  cursor?: string,
  search = "",
): Promise<NovaServerPage | null> {
  try {
    const lookup = parseAttachmentPickerSearch(search);
    if (!lookup) return null;
    const scope = await requireNovaPageScope(regionId, projectId);
    if (lookup.kind !== "id") {
      return await readProjectNovaServerPage(
        scope, cursor, lookup.kind === "name" ? lookup.value : undefined,
      );
    }
    if (cursor !== undefined) return null;
    let servers: Server[] = [];
    try {
      const { server } = z.object({ server: serverSchema }).parse(
        await readNovaServer(scope.regionId, "/servers/" + lookup.value),
      );
      if (server.id.toLowerCase() === lookup.value && normalizeProjectId(server.tenant_id) === scope.owner)
        servers = [server];
    } catch (error) {
      if (!(error instanceof OpenStackRequestError && (error.status === 403 || error.status === 404)))
        throw error;
    }
    return { servers, nextCursor: null };
  } catch (error) {
    unstable_rethrow(error);
    // Keep a recoverable list failure inside the picker, not at the route boundary.
    return null;
  }
}
