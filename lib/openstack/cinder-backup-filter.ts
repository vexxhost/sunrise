import { z } from "zod";
import { cinderSourceVolumeId } from "./cinder-source-volume";

export const cinderBackupVolumeFilter = cinderSourceVolumeId.nullable();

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
