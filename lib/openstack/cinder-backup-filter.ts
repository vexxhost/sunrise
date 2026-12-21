import { z } from "zod";
import { cinderSourceVolumeId } from "./cinder-source-volume";
import { cinderResourceNameFilter } from "./cinder-resource-name";

export const cinderBackupVolumeFilter = cinderSourceVolumeId.nullable();
export const CINDER_BACKUP_PAGE_SIZE = 20;

export const cinderBackupStatuses = [
  "available",
  "creating",
  "restoring",
  "deleting",
  "error",
  "error_deleting",
] as const;

export const cinderBackupStatusFilter = z.enum(cinderBackupStatuses).nullable();
export type CinderBackupStatusFilter = z.infer<typeof cinderBackupStatusFilter>;

export const cinderBackupInventoryPage = z.strictObject({
  cursor: z.string().max(512).nullable(),
  volumeId: cinderBackupVolumeFilter,
  status: cinderBackupStatusFilter,
  name: cinderResourceNameFilter,
});

export type CinderBackupInventoryPage = z.input<typeof cinderBackupInventoryPage>;
