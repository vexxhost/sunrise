import type { ImageStatus, Server } from "@/types/openstack";
import { z } from "zod";
import type { MutationResult } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { novaSingleLineText } from "./nova-instance-identity";
import { normalizeServerDeviceName } from "./server-volumes";

export const NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION = "2.45";
export const novaSnapshotName = novaSingleLineText.min(
  1,
  "Enter a snapshot name.",
);
export const unconfirmedInstanceSnapshotMessage =
  "Nova did not confirm the snapshot request. Check Images before submitting it again.";
export const unconfirmedVolumeBackedSnapshotMessage =
  "Nova did not confirm the snapshot request. Check Images and Volume Snapshots before submitting it again.";

export type InstanceSnapshotStatus = {
  imageStatus: ImageStatus;
  bootSnapshot?: { id: string; status: string } | { issue: string; retryable?: boolean };
};

type SnapshotSource = Pick<
  Server,
  | "status"
  | "image"
  | "OS-EXT-STS:task_state"
  | "OS-EXT-SRV-ATTR:root_device_name"
  | "os-extended-volumes:volumes_attached"
>;

export function instanceSnapshotBlocker(server: SnapshotSource): string | null {
  const attached = server["os-extended-volumes:volumes_attached"];
  if (!Array.isArray(attached) || (server.image !== "" && !server.image?.id)) {
    return "The instance boot source could not be verified.";
  }
  const root = normalizeServerDeviceName(
    server["OS-EXT-SRV-ATTR:root_device_name"],
  );
  if (server.image === "") {
    if (server.status !== "SHUTOFF" || server["OS-EXT-STS:task_state"]) {
      return "Stop the volume-backed instance before creating a snapshot.";
    }
    if (attached.length !== 1 || !root) {
      return "A volume-backed instance must have one verified boot volume and no other attached volumes.";
    }
    return null;
  }
  if (
    server["OS-EXT-STS:task_state"] ||
    !["ACTIVE", "SHUTOFF", "PAUSED", "SUSPENDED"].includes(server.status)
  ) {
    return "Wait for an idle running, stopped, paused, or suspended instance before creating a snapshot.";
  }
  if (attached.length > 0 && !root) {
    return "Nova did not report the root device, so the attached volumes cannot be verified as data disks.";
  }
  return null;
}

export const snapshotImageStatus = z.enum([
  "queued",
  "saving",
  "active",
  "killed",
  "deleted",
  "pending_delete",
  "deactivated",
  "uploading",
  "importing",
] satisfies ImageStatus[]);

export function instanceSnapshotProgress(
  { imageStatus, bootSnapshot }: InstanceSnapshotStatus,
  volumeBacked: boolean,
) {
  if (["queued", "saving", "uploading", "importing"].includes(imageStatus)) {
    return "pending";
  }
  if (imageStatus !== "active") return "unavailable";
  if (!volumeBacked) return "ready";
  if (bootSnapshot && "status" in bootSnapshot) {
    if (bootSnapshot.status === "available") return "ready";
    if (bootSnapshot.status === "creating") return "pending";
    return "unavailable";
  }
  return "unverified";
}

export function instanceSnapshotReadback(
  result: MutationResult<InstanceSnapshotStatus>,
  volumeBacked: boolean,
): MutationResult<OperationReadback> {
  if (!result.ok) {
    // Glance can return 404 immediately after Nova accepts the snapshot.
    return result.error.status === 404
      ? { ...result, error: { ...result.error, retryable: true } }
      : result;
  }

  const { imageStatus, bootSnapshot } = result.data;
  const progress = instanceSnapshotProgress(result.data, volumeBacked);
  const creationFailed =
    imageStatus === "killed" ||
    (volumeBacked && imageStatus === "active" &&
      bootSnapshot && "status" in bootSnapshot && bootSnapshot.status === "error");
  return {
    ...result,
    data: creationFailed
      ? "failed"
      : progress === "ready"
        ? "succeeded"
        : progress === "pending" ||
            (progress === "unverified" &&
              bootSnapshot && "issue" in bootSnapshot && bootSnapshot.retryable)
          ? "pending"
          : "unverified",
  };
}
