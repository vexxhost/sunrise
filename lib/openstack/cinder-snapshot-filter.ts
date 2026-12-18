import { z } from "zod";
import { cinderResourceNameFilter } from "./cinder-resource-name";
import { cinderSourceVolumeId } from "./cinder-source-volume";

export const cinderSnapshotStatuses = [
  "available", "creating", "backing-up", "restoring", "deleting",
  "unmanaging", "error", "error_deleting",
] as const;

export const cinderSnapshotFilters = z.object({
  volumeId: cinderSourceVolumeId.nullable().default(null),
  status: z.enum(cinderSnapshotStatuses).nullable().default(null),
  name: cinderResourceNameFilter.default(null),
});

export type CinderSnapshotFilters = z.output<typeof cinderSnapshotFilters>;
