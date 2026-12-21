import { z } from "zod";
import { CINDER_BACKUP_PAGE_SIZE, cinderBackupVolumeFilter } from "./cinder-backup-filter";
import { cinderResourceNameFilter } from "./cinder-resource-name";

export const MAX_CINDER_DELETE_BATCH_SIZE = 50;
export const volumeDeleteReceipt = z.object({
  id: z.uuid().toLowerCase(),
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
});

export const volumeSnapshotDeleteReceipt = volumeDeleteReceipt.extend({ sourceId: volumeDeleteReceipt.shape.id });
export const volumeBackupDeleteReceipt = volumeDeleteReceipt.extend({
  sourceId: cinderBackupVolumeFilter,
  backupName: cinderResourceNameFilter,
});
const outcome = z.enum(["succeeded", "failed", "unverified"]).optional();
const uniqueTargets = (targets: { id: string }[]) => new Set(targets.map(({ id }) => id)).size === targets.length;

export const volumeDeleteBatchTargets = z.array(volumeDeleteReceipt.extend({ outcome }))
  .min(1).max(MAX_CINDER_DELETE_BATCH_SIZE).refine(uniqueTargets);
export const volumeSnapshotDeleteBatchTargets = z.array(volumeSnapshotDeleteReceipt.extend({ outcome }))
  .min(1).max(MAX_CINDER_DELETE_BATCH_SIZE).refine(uniqueTargets);
export const volumeBackupDeleteBatchTargets = z.array(volumeBackupDeleteReceipt.extend({ outcome }))
  .min(1).max(CINDER_BACKUP_PAGE_SIZE).refine(uniqueTargets);

export type VolumeDeleteBatchTarget = z.output<typeof volumeDeleteBatchTargets>[number];
export type VolumeSnapshotDeleteBatchTarget = z.output<typeof volumeSnapshotDeleteBatchTargets>[number];
export type VolumeBackupDeleteBatchTarget = z.output<typeof volumeBackupDeleteBatchTargets>[number];
