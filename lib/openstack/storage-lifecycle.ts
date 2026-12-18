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

export function canAttachVolume(volume: Volume) {
  return (
    volume.status === "available" ||
    (volume.multiattach && volume.status === "in-use")
  );
}

export function canDetachVolume(volume: Volume) {
  return volume.attachments.length > 0 && volume.status === "in-use";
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

export function canSnapshotVolume(volume: Volume) {
  return volume.status === "available" || volume.status === "in-use";
}

export function canDeleteVolume(volume: Volume) {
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

export function mergeVolumeUpdates(
  current: Volume[],
  updates: ReadonlyMap<string, Volume>,
) {
  let changed = false;
  const next = current.map((volume) => {
    const updated = updates.get(volume.id);
    changed = changed || Boolean(updated && updated !== volume);
    return updated ?? volume;
  });
  return changed ? next : current;
}

export function mergeSnapshotUpdates(
  current: Snapshot[],
  updates: ReadonlyMap<string, Snapshot>,
) {
  let changed = false;
  const next = current.map((snapshot) => {
    const updated = updates.get(snapshot.id);
    changed = changed || Boolean(updated && updated !== snapshot);
    return updated ?? snapshot;
  });
  return changed ? next : current;
}
