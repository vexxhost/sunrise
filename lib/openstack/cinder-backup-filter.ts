import { z } from "zod";

export const cinderBackupVolumeFilter = z
  .uuid()
  .toLowerCase()
  .refine((id) => id !== "00000000-0000-0000-0000-000000000000")
  .nullable();
