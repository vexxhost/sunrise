import { canModifyServerAttachments } from "./server-lifecycle";
import { canAttachVolume } from "./storage-lifecycle";

type AttachmentServer = {
  id: string;
  status: string;
  locked?: boolean;
  "OS-EXT-STS:task_state"?: string | null;
  "os-extended-volumes:volumes_attached"?: readonly { id: string }[];
};
type AttachVolume = {
  id: string;
  status: string;
  multiattach?: boolean | null;
  attachments: readonly { server_id: string }[];
};

function isShelved(server: AttachmentServer) {
  return ["SHELVED", "SHELVED_OFFLOADED"].includes(server.status.toUpperCase());
}

export function canAcceptVolumeAttachment(server: AttachmentServer) {
  return (
    (!server.locked && !server["OS-EXT-STS:task_state"] && isShelved(server)) ||
    canModifyServerAttachments({
      status: server.status,
      locked: server.locked === true,
      "OS-EXT-STS:task_state": server["OS-EXT-STS:task_state"] ?? undefined,
    })
  );
}

export function volumeAttachIssue(
  volume: AttachVolume,
  server: AttachmentServer,
  tag?: string,
) {
  if (!canAcceptVolumeAttachment(server)) {
    return "This instance is locked or busy, or its state does not allow attaching a volume.";
  }
  if (
    (Array.isArray(volume.attachments) &&
      volume.attachments.some(
        ({ server_id }) => server_id?.toLowerCase() === server.id.toLowerCase(),
      )) ||
    server["os-extended-volumes:volumes_attached"]?.some(
      ({ id }) => id.toLowerCase() === volume.id.toLowerCase(),
    )
  ) {
    return "This volume is already attached to the selected instance.";
  }
  if (!canAttachVolume(volume)) {
    return "This volume is no longer available for a new attachment.";
  }
  if (server.status.toUpperCase() === "SHELVED_OFFLOADED") {
    if (volume.status === "in-use") {
      return "An already attached volume cannot be added to a shelved-offloaded instance.";
    }
    if (tag?.trim()) {
      return "Remove the device tag or unshelve the instance before attaching a tagged volume.";
    }
  }
  return null;
}
