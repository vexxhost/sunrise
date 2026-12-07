"use server";

import { z } from "zod";
import type { Image } from "@/types/openstack";
import {
  GLANCE_TAG_FILTER_MAX_TAGS,
  imageMatchesGlanceTagFilter,
  withGlanceTagFilter,
  type GlanceTagFilter,
} from "./glance-tag-filters";
import {
  glanceImageId,
  glanceImageRead,
  glanceNextImageMarker,
  type GlanceImageReadScope,
} from "./glance-image-read";
import type { GlanceImageCatalogPage } from "./glance-image-catalog";
import { OpenStackPayloadError } from "./request";

const filterSchema = z.strictObject({
  tags: z.array(z.string()).max(GLANCE_TAG_FILTER_MAX_TAGS),
});
const imageFields = z.object({
  id: glanceImageId,
  name: z.string().nullish(),
  status: z.string().min(1),
  tags: z.array(z.string()).optional(),
});
const response = z.object({
  images: z.array(
    z.custom<Image>((image) => imageFields.safeParse(image).success),
  ),
  next: z.string().min(1).nullish(),
});

export async function listGlanceImageCatalogPage(
  scope: GlanceImageReadScope,
  filter?: GlanceTagFilter,
  pageMarker?: string | null,
): Promise<GlanceImageCatalogPage> {
  const marker = glanceImageId.nullish().parse(pageMarker);
  const parsedFilter = filterSchema.optional().parse(filter);
  const query = withGlanceTagFilter(
    new URLSearchParams({ limit: "50", sort: "created_at:desc,id:desc" }),
    parsedFilter,
  );
  if (marker) query.set("marker", marker);
  const read = await glanceImageRead(scope);
  const page = response.parse(await read(`/v2/images?${query}`));
  const nextMarker = page.next
    ? glanceNextImageMarker(page.next, page.images.at(-1)?.id)
    : null;
  if (nextMarker && nextMarker === marker) {
    throw new OpenStackPayloadError("Repeated Glance image pagination marker");
  }
  return {
    images: parsedFilter
      ? page.images.filter((image) =>
          imageMatchesGlanceTagFilter(image.tags ?? [], parsedFilter),
        )
      : page.images,
    nextMarker,
  };
}
