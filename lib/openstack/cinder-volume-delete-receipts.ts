import { z } from "zod";

export const MAX_CINDER_VOLUME_DELETE_BATCH_SIZE = 50;
export const volumeDeleteReceipt = z.object({
  id: z.uuid().toLowerCase(),
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
});

export const volumeDeleteBatchTargets = z.array(volumeDeleteReceipt.extend({
  outcome: z.enum(["succeeded", "failed", "unverified"]).optional(),
})).min(1).max(MAX_CINDER_VOLUME_DELETE_BATCH_SIZE)
  .refine((targets) => new Set(targets.map(({ id }) => id)).size === targets.length);

export type VolumeDeleteBatchTarget = z.output<typeof volumeDeleteBatchTargets>[number];
