import "server-only";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";
import { OpenStackPayloadError } from "./request";
import { openstackRequest } from "./request-server";

export const glanceImageId = z.uuid().toLowerCase();
export type GlanceImageReadScope = { projectId: string; regionId: string };

export async function glanceImageRead(scope: GlanceImageReadScope) {
  const session = await getSession();
  if (
    !session.regionId ||
    session.regionId !== scope?.regionId ||
    typeof scope.projectId !== "string" ||
    !session.projectId ||
    normalizeProjectId(session.projectId) !==
      normalizeProjectId(scope.projectId)
  ) {
    throw new Error(
      "Image lookup does not match the active project and region.",
    );
  }
  if (!isServiceEnabled(getServicePolicy(), "image", session.regionId)) {
    throw new Error("Images are unavailable in this region.");
  }
  const regionId = session.regionId;
  return (path: string) =>
    openstackRequest<unknown>({
      regionId,
      serviceName: "glance",
      serviceType: "image",
      path,
      errorMode: "throw",
    });
}

export function glanceNextImageMarker(
  next: string,
  lastId: string | undefined,
) {
  // Only accept the marker, never the upstream link's host or query filters.
  const link = URL.parse(next, "https://glance.invalid/v2/images");
  const markers = link?.searchParams.getAll("marker") ?? [];
  const marker = glanceImageId.safeParse(markers[0]);
  if (
    !link?.pathname.endsWith("/v2/images") ||
    markers.length !== 1 ||
    !marker.success ||
    marker.data !== lastId?.toLowerCase()
  ) {
    throw new OpenStackPayloadError("Invalid Glance image pagination link");
  }
  return marker.data;
}
