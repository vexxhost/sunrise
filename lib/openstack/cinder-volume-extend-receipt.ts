import { z } from "zod";

export const MAX_CINDER_VOLUME_SIZE_GIB = 1_048_576;
export const cinderVolumeSize = z.int().min(1).max(MAX_CINDER_VOLUME_SIZE_GIB);
export const cinderVolumeExtendTarget = z.object({
  previousSize: cinderVolumeSize,
  size: cinderVolumeSize,
});

export type CinderVolumeExtendTarget = z.infer<typeof cinderVolumeExtendTarget>;
export type CinderVolumeExtendReceipt = CinderVolumeExtendTarget & { id: string; name: string };
