"use server";

import { z } from "zod";
import type { Image } from "@/types/openstack";
import {
  GLANCE_TAG_FILTER_MAX_TAGS,
  withGlanceTagFilter,
} from "./glance-tag-filters";
import {
  glanceImageId,
  glanceImageRead,
  glanceNextImageMarker,
  type GlanceImageReadScope,
} from "./glance-image-read";
import type {
  GlanceImageCatalogFilters,
  GlanceImageCatalogPage,
} from "./glance-image-catalog";
import { matchesImageCatalogFilters } from "./image-lifecycle";
import { OpenStackPayloadError } from "./request";

const filterSchema = z.strictObject({
  tagFilter: z.strictObject({
    tags: z.array(z.string()).max(GLANCE_TAG_FILTER_MAX_TAGS),
  }).optional(),
  ownedByProject: z.boolean().optional(),
}).default({});
const imageFields = z.object({
  id: glanceImageId,
  name: z.string().nullish(),
  status: z.string().min(1),
  owner: z.string().nullish(),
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
  filters?: GlanceImageCatalogFilters,
  pageMarker?: string | null,
): Promise<GlanceImageCatalogPage> {
  const marker = glanceImageId.nullish().parse(pageMarker);
  const { tagFilter, ownedByProject } = filterSchema.parse(filters);
  const read = await glanceImageRead(scope);
  const ownerProjectId = ownedByProject ? scope.projectId : undefined;
  const query = withGlanceTagFilter(
    new URLSearchParams({ limit: "50", sort: "created_at:desc,id:desc" }),
    tagFilter,
  );
  if (ownerProjectId) query.set("owner", ownerProjectId);
  if (marker) query.set("marker", marker);
  const page = response.parse(await read(`/v2/images?${query}`));
  const nextMarker = page.next
    ? glanceNextImageMarker(page.next, page.images.at(-1)?.id)
    : null;
  if (nextMarker && nextMarker === marker) {
    throw new OpenStackPayloadError("Repeated Glance image pagination marker");
  }
  return {
    images: tagFilter || ownerProjectId
      ? page.images.filter((image) =>
          matchesImageCatalogFilters(image, tagFilter, ownerProjectId),
        )
      : page.images,
    nextMarker,
  };
}
