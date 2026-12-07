import type { ImageStatus, Server } from "@/types/openstack";
import { z } from "zod";
import { novaSingleLineText } from "./nova-instance-identity";
import { normalizeServerDeviceName } from "./server-volumes";

export const NOVA_SNAPSHOT_IMAGE_ID_MICROVERSION = "2.45";
export const novaSnapshotName = novaSingleLineText.min(
  1,
  "Enter a snapshot name.",
);

type SnapshotSource = Pick<
  Server,
  | "status"
  | "image"
  | "OS-EXT-STS:task_state"
  | "OS-EXT-SRV-ATTR:root_device_name"
  | "os-extended-volumes:volumes_attached"
>;

export function instanceSnapshotBlocker(server: SnapshotSource): string | null {
  if (server.image === "") {
    return "Volume-backed instance snapshots are not available in Sunrise yet. Individual volumes can be snapshotted from Volumes.";
  }
  if (
    !server.image?.id ||
    !Array.isArray(server["os-extended-volumes:volumes_attached"])
  ) {
    return "The instance boot source could not be verified.";
  }
  if (
    server["OS-EXT-STS:task_state"] ||
    !["ACTIVE", "SHUTOFF", "PAUSED", "SUSPENDED"].includes(server.status)
  ) {
    return "Wait for an idle running, stopped, paused, or suspended instance before creating a snapshot.";
  }
  if (
    server["os-extended-volumes:volumes_attached"].length > 0 &&
    !normalizeServerDeviceName(server["OS-EXT-SRV-ATTR:root_device_name"])
  ) {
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

export function instanceSnapshotProgress(status: ImageStatus) {
  switch (status) {
    case "active":
      return "ready";
    case "queued":
    case "saving":
    case "uploading":
    case "importing":
      return "pending";
    default:
      return "unavailable";
  }
}
