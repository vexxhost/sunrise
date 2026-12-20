import { z } from "zod";
import { volumeBootableFlag } from "./storage-lifecycle";

export const CINDER_ATTACHED_VOLUME_EXTEND_MICROVERSION = "3.42";
export const MAX_CINDER_VOLUME_SIZE_GIB = 1_048_576;
export const cinderVolumeSize = z.int().min(1).max(MAX_CINDER_VOLUME_SIZE_GIB);
const uuid = z.uuid().toLowerCase();
const extendAttachment = z.object({ serverId: uuid, attachmentId: uuid });
export const cinderVolumeExtendTarget = z.object({
  previousSize: cinderVolumeSize,
  size: cinderVolumeSize,
  attachment: extendAttachment.optional(),
});

export type CinderVolumeExtendTarget = z.infer<typeof cinderVolumeExtendTarget>;
export type CinderVolumeExtendReceipt = CinderVolumeExtendTarget & { id: string; name: string };
export type CinderVolumeExtendAttachment = z.infer<typeof extendAttachment>;

const cinderAttachment = z.object({
  server_id: uuid,
  attachment_id: uuid,
  volume_id: uuid,
  device: z.string().min(1),
});

export function getCinderSingleVolumeAttachment(volume: { id: string; attachments?: readonly unknown[] }) {
  if (volume.attachments?.length !== 1) return undefined;
  const attachment = cinderAttachment.safeParse(volume.attachments[0]).data;
  return attachment?.volume_id === volume.id ? attachment : undefined;
}

export function getCinderAttachedVolumeExtendTarget(volume: {
  id: string;
  status: string;
  attachments?: readonly unknown[];
  bootable?: unknown;
  multiattach?: unknown;
}): CinderVolumeExtendAttachment | undefined {
  if (volume.status !== "in-use" || volumeBootableFlag(volume.bootable) !== false ||
      volume.multiattach !== false) return undefined;
  const attachment = getCinderSingleVolumeAttachment(volume);
  return attachment ? { serverId: attachment.server_id, attachmentId: attachment.attachment_id } : undefined;
}
