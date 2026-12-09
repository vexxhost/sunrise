import type { NovaImageSource } from "./nova-image-source";

export const GLANCE_IMAGE_SEARCH_LIMIT = 255;

export type GlanceImageChoice = {
  id: string;
  source?: NovaImageSource;
  name?: string | null;
  owner?: string | null;
  disk_format?: string | null;
  visibility?: string | null;
  size?: number | null;
  virtual_size?: number | null;
  min_disk?: number | null;
  min_ram?: number | null;
  os_distro?: string | number | null;
  os_type?: string | number | null;
  os_version?: string | number | null;
  os_versions?: string | number | null;
};

export type GlanceImageChoicePage = {
  images: GlanceImageChoice[];
  nextMarker: string | null;
};
