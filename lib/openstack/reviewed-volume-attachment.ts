import { z } from "zod";
import { normalizeServerDeviceName } from "./server-volumes";

const uuid = z.uuid().toLowerCase();
export const reviewedVolumeAttachmentSchema = z.object({
  volumeId: uuid,
  serverId: uuid,
  attachmentId: uuid,
  device: z
    .string()
    .max(255)
    .refine(
      (value) => normalizeServerDeviceName(value) !== undefined,
      "The attachment must have a reported device.",
    ),
});

export type ReviewedVolumeAttachment = z.output<
  typeof reviewedVolumeAttachmentSchema
>;

export function reviewVolumeAttachment(
  volumeId: string,
  attachment: { attachment_id?: string; server_id?: string; device?: string },
) {
  return reviewedVolumeAttachmentSchema.safeParse({
    volumeId,
    serverId: attachment.server_id,
    attachmentId: attachment.attachment_id,
    device: attachment.device,
  }).data;
}

export function sameReviewedVolumeAttachment(
  first?: ReviewedVolumeAttachment,
  second?: ReviewedVolumeAttachment,
) {
  return Boolean(
    first &&
    second &&
    first.volumeId === second.volumeId &&
    first.serverId === second.serverId &&
    first.attachmentId === second.attachmentId &&
    normalizeServerDeviceName(first.device) ===
      normalizeServerDeviceName(second.device),
  );
}
