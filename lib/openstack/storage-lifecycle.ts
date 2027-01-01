import type { Snapshot, Volume } from "@/types/openstack";

const VOLUME_TRANSITION_STATUSES = new Set([
  "attaching",
  "backing-up",
  "creating",
  "deleting",
  "detaching",
  "downloading",
  "extending",
  "maintenance",
  "reserved",
  "restoring-backup",
  "retyping",
  "uploading",
]);

const VOLUME_DELETE_STATUSES = new Set([
  "available",
  "error",
  "error_extending",
  "error_managing",
  "error_restoring",
]);

const SNAPSHOT_TRANSITION_STATUSES = new Set([
  "creating",
  "deleting",
  "restoring",
]);

export function isVolumeTransitioning(volume: Pick<Volume, "status">) {
  return VOLUME_TRANSITION_STATUSES.has(volume.status.toLowerCase());
}

export function canEditVolume(volume: Pick<Volume, "status">) {
  return !isVolumeTransitioning(volume);
}

export function canAttachVolume(volume: Pick<Volume, "status"> & {
  multiattach?: boolean | null;
  attachments: readonly unknown[];
}) {
  if (!Array.isArray(volume.attachments)) return false;
  return volume.status === "available"
    ? volume.attachments.length === 0
    : volume.status === "in-use" && volume.multiattach === true && volume.attachments.length > 0;
}

export function canDetachVolume(volume: Pick<Volume, "status"> & {
  attachments: readonly Pick<Volume["attachments"][number], "server_id">[];
}) {
  return volume.status === "in-use" && volume.attachments.some(({ server_id }) => Boolean(server_id));
}

export function isAvailableDetachedVolume(volume: Pick<Volume, "status"> & { attachments: readonly unknown[] }) {
  return volume.status === "available" && volume.attachments.length === 0;
}

export const canExtendVolume = isAvailableDetachedVolume;

export function volumeBootableFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const flag = value.toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return null;
}

export function canSnapshotVolume(volume: Pick<Volume, "status">) {
  return volume.status === "available" || volume.status === "in-use";
}

export function canDeleteVolume(volume: Pick<Volume, "status"> & {
  attachments: readonly unknown[];
  group_id?: string | null;
}) {
  return (
    VOLUME_DELETE_STATUSES.has(volume.status.toLowerCase()) &&
    volume.attachments.length === 0 &&
    !volume.group_id
  );
}

export function isSnapshotTransitioning(snapshot: Pick<Snapshot, "status">) {
  return SNAPSHOT_TRANSITION_STATUSES.has(snapshot.status.toLowerCase());
}

export function canDeleteSnapshot(snapshot: Pick<Snapshot, "status">) {
  return snapshot.status === "available" || snapshot.status === "error";
}

export function cinderBackupDeletionBlocker(backup: { status: string; has_dependent_backups?: boolean | null }) {
  if (backup.has_dependent_backups === true) return "Delete dependent backups before deleting this backup.";
  if (backup.status !== "available" && backup.status !== "error") return "Only available or failed backups can be deleted.";
  if (backup.has_dependent_backups !== false) return "Cinder did not report whether this backup has dependents.";
  return null;
}
