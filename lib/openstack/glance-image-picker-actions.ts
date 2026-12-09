"use server";

import { z } from "zod";
import { OpenStackPayloadError, isOpenStackNotFoundError } from "./request";
import { novaImageSource } from "./nova-image-source";
import {
  glanceImageId as uuid,
  glanceImageRead,
  glanceNextImageMarker,
  type GlanceImageReadScope,
} from "./glance-image-read";
import {
  GLANCE_IMAGE_SEARCH_LIMIT,
  type GlanceImageChoice,
  type GlanceImageChoicePage,
} from "./glance-image-picker";

const osProperty = z.union([z.string(), z.number()]).nullish().catch(undefined);
const imageSchema = z.object({
  id: uuid,
  name: z.string().nullish(),
  owner: z.string().nullish().catch(undefined),
  status: z.string(),
  os_hidden: z.boolean().nullish(),
  visibility: z.string().nullish(),
  disk_format: z.string().nullish(),
  container_format: z.string().nullish(),
  size: z.number().nullish(),
  virtual_size: z.number().nullish(),
  min_disk: z.number().nullish(),
  min_ram: z.number().nullish(),
  image_type: z.unknown().optional(),
  block_device_mapping: z.unknown().optional(),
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

function imageChoice(
  image: z.output<typeof imageSchema>,
): GlanceImageChoice | null {
  const {
    status,
    os_hidden,
    container_format,
    image_type,
    block_device_mapping,
    ...choice
  } = image;
  if (
    status !== "active" ||
    os_hidden === true ||
    [container_format, choice.disk_format].some(
      (format) => format === "aki" || format === "ari",
    )
  )
    return null;
  const source = novaImageSource({
    image_type,
    block_device_mapping,
    size: choice.size,
  });
  return source ? { ...choice, source } : choice;
}

async function readChoice(
  read: Awaited<ReturnType<typeof glanceImageRead>>,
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

export async function getGlanceImageChoice(
  scope: GlanceImageReadScope,
  imageId: string,
) {
  const id = uuid.parse(imageId);
  return readChoice(await glanceImageRead(scope), id);
}

export async function listGlanceImageChoices(
  scope: GlanceImageReadScope,
  search: string,
  pageMarker?: string | null,
): Promise<GlanceImageChoicePage> {
  const term = searchSchema.parse(search);
  let marker = uuid.nullish().parse(pageMarker) ?? null;
  const read = await glanceImageRead(scope);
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
      ? glanceNextImageMarker(page.next, page.images.at(-1)?.id)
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
