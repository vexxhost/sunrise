"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";
import { OpenStackPayloadError } from "./request";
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
const payloadSchema = z.object({
  servers: z.array(
    z.custom<Server>((value) => serverScopeSchema.safeParse(value).success),
  ),
  servers_links: z
    .array(z.object({ rel: z.string(), href: z.string() }))
    .nullish(),
});

function cursorSignature(regionId: string, projectId: string, marker: string) {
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
      ]),
    )
    .digest();
}

export async function listProjectNovaServerPage(
  regionId: string | undefined,
  projectId: string | undefined,
  cursor?: string,
): Promise<NovaServerPage> {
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

  const query = new URLSearchParams([
    ["limit", String(pageSize)],
    ["sort_key", "created_at"],
    ["sort_key", "uuid"],
    ["sort_dir", "desc"],
    ["sort_dir", "desc"],
  ]);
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
    const expected = cursorSignature(regionId, owner, marker);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(signature, expected)
    ) {
      throw new Error("Invalid Compute page cursor.");
    }
    query.set("marker", marker);
  }

  const payload = payloadSchema.parse(
    await openstackRequest<unknown>({
      regionId,
      serviceType: "compute",
      serviceName: "nova",
      path: `${collectionPath}?${query}`,
      apiVersion: "compute 2.79",
      errorMode: "throw",
    }),
  );
  const seen = new Set<string>();
  const servers = payload.servers.filter(({ id, tenant_id }) => {
    const key = id.toLowerCase();
    if (normalizeProjectId(tenant_id) !== owner || seen.has(key)) return false;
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
  const signature = cursorSignature(regionId, owner, nextMarker.data);
  return {
    servers,
    nextCursor: `${nextMarker.data}.${signature.toString("base64url")}`,
  };
}

export async function listNovaAttachmentInstancePage(
  regionId: string,
  projectId: string,
  cursor?: string,
): Promise<NovaServerPage | null> {
  try {
    return await listProjectNovaServerPage(regionId, projectId, cursor);
  } catch (error) {
    unstable_rethrow(error);
    // Keep a recoverable list failure inside the picker, not at the route boundary.
    return null;
  }
}
