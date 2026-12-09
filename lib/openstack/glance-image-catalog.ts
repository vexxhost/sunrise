import type { Image } from "@/types/openstack";
import type { GlanceTagFilter } from "./glance-tag-filters";

export const GLANCE_IMAGE_OWNERSHIP_PARAM = "ownership";
export const GLANCE_IMAGE_OWNERSHIP_PROJECT = "project";

export type GlanceImageCatalogFilters = {
  tagFilter?: GlanceTagFilter;
  ownedByProject?: boolean;
};

export type GlanceImageCatalogPage = {
  images: Image[];
  nextMarker: string | null;
};

export type GlanceImageCatalog = GlanceImageCatalogPage & {
  generation: string;
  loadedMarkers: string[];
};

export function appendGlanceImageCatalogPage(
  catalog: GlanceImageCatalog | undefined,
  request: { generation: string; marker: string },
  page: GlanceImageCatalogPage,
) {
  if (
    !catalog ||
    catalog.generation !== request.generation ||
    catalog.nextMarker !== request.marker
  )
    return catalog;

  const images = new Map(
    catalog.images.map((image) => [image.id.toLowerCase(), image]),
  );
  for (const image of page.images) {
    const id = image.id.toLowerCase();
    if (!images.has(id)) images.set(id, image);
  }
  return {
    ...catalog,
    images: [...images.values()],
    nextMarker: page.nextMarker,
    loadedMarkers: [...catalog.loadedMarkers, request.marker],
  };
}
