import { z } from "zod";

export const cinderBackupVolumeFilter = z
  .uuid()
  .toLowerCase()
  .refine((id) => id !== "00000000-0000-0000-0000-000000000000")
  .nullable();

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
