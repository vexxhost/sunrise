"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession, normalizeProjectId } from "@/lib/session";
import { OpenStackPayloadError, isOpenStackNotFoundError } from "./request";
import { openstackRequest } from "./request-server";
import {
  GLANCE_IMAGE_SEARCH_LIMIT,
  type GlanceImageChoice,
  type GlanceImageChoicePage,
} from "./glance-image-picker";

const uuid = z.uuid().toLowerCase();
const osProperty = z.union([z.string(), z.number()]).nullish().catch(undefined);
const imageSchema = z.object({
  id: uuid,
  name: z.string().nullish(),
  status: z.string(),
  os_hidden: z.boolean().nullish(),
  visibility: z.string().nullish(),
  disk_format: z.string().nullish(),
  container_format: z.string().nullish(),
  size: z.number().nullish(),
  virtual_size: z.number().nullish(),
  min_disk: z.number().nullish(),
  os_distro: osProperty,
  os_type: osProperty,
  os_version: osProperty,
  os_versions: osProperty,
});
const pageSchema = z.object({
  images: z.array(imageSchema),
  next: z.string().min(1).nullish(),
});
const searchSchema = z
  .string()
  .trim()
  .max(GLANCE_IMAGE_SEARCH_LIMIT)
  .toLowerCase();
const browsePageSize = 25;
const searchPageSize = 50;
const searchPageBudget = 2;

type Scope = { projectId: string; regionId: string };

async function glanceRead(scope: Scope) {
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

function imageChoice(
  image: z.output<typeof imageSchema>,
): GlanceImageChoice | null {
  const { status, os_hidden, container_format, ...choice } = image;
  if (
    status !== "active" ||
    os_hidden === true ||
    [container_format, choice.disk_format].some(
      (format) => format === "aki" || format === "ari",
    )
  )
    return null;
  return choice;
}

async function readChoice(
  read: Awaited<ReturnType<typeof glanceRead>>,
  id: string,
) {
  try {
    const image = imageSchema.parse(await read(`/v2/images/${id}`));
    if (image.id !== id)
      throw new OpenStackPayloadError("Glance returned a different image");
    return imageChoice(image);
  } catch (error) {
    if (isOpenStackNotFoundError(error)) return null;
    throw error;
  }
}

function nextImageMarker(next: string, lastId: string | undefined) {
  // Only accept the marker, never the upstream link's host or query filters.
  const link = URL.parse(next, "https://glance.invalid/v2/images");
  const markers = link?.searchParams.getAll("marker") ?? [];
  const marker = uuid.safeParse(markers[0]);
  if (
    !link?.pathname.endsWith("/v2/images") ||
    markers.length !== 1 ||
    !marker.success ||
    marker.data !== lastId
  ) {
    throw new OpenStackPayloadError("Invalid Glance image pagination link");
  }
  return marker.data;
}

export async function getGlanceImageChoice(scope: Scope, imageId: string) {
  const id = uuid.parse(imageId);
  return readChoice(await glanceRead(scope), id);
}

export async function listGlanceImageChoices(
  scope: Scope,
  search: string,
  pageMarker?: string | null,
): Promise<GlanceImageChoicePage> {
  const term = searchSchema.parse(search);
  let marker = uuid.nullish().parse(pageMarker) ?? null;
  const read = await glanceRead(scope);
  const imageId = uuid.safeParse(term);
  if (imageId.success) {
    const image = await readChoice(read, imageId.data);
    return { images: image ? [image] : [], nextMarker: null };
  }

  const visited = new Set(marker ? [marker] : []);
  const images = new Map<string, GlanceImageChoice>();
  for (let index = 0; index < (term ? searchPageBudget : 1); index++) {
    const query = new URLSearchParams({
      limit: String(term ? searchPageSize : browsePageSize),
      sort: "created_at:desc,id:desc",
      status: "active",
    });
    if (marker) query.set("marker", marker);
    const page = pageSchema.parse(await read(`/v2/images?${query}`));
    for (const candidate of page.images) {
      const image = imageChoice(candidate);
      if (
        image &&
        (!term ||
          image.name?.toLowerCase().includes(term) ||
          image.id.includes(term))
      ) {
        images.set(image.id, image);
      }
    }
    marker = page.next
      ? nextImageMarker(page.next, page.images.at(-1)?.id)
      : null;
    if (!marker) break;
    if (visited.has(marker))
      throw new OpenStackPayloadError(
        "Repeated Glance image pagination marker",
      );
    visited.add(marker);
    if (images.size >= browsePageSize) break;
  }
  return { images: [...images.values()], nextMarker: marker };
}
