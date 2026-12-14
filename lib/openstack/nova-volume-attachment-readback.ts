import type { Server } from "@/types/openstack";

export type NovaVolumeAttachmentChange =
  | { kind: "detach"; volumeId: string }
  | { kind: "policy"; volumeId: string; deleteOnTermination: boolean };

export async function waitForNovaVolumeAttachmentChange(
  change: NovaVolumeAttachmentChange,
  read: () => Promise<Pick<Server, "os-extended-volumes:volumes_attached">>,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1250)),
): Promise<"confirmed" | "detached" | "unconfirmed"> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0) await wait();
    try {
      const server = await read();
      const attachments = server["os-extended-volumes:volumes_attached"];
      if (!Array.isArray(attachments) || attachments.some(({ id }) => !id))
        continue;
      const attachment = attachments.find(({ id }) => id === change.volumeId);
      if (!attachment) return "detached";
      if (
        change.kind === "policy" &&
        attachment.delete_on_termination === change.deleteOnTermination
      ) {
        return "confirmed";
      }
    } catch {
      // An unreadable server cannot confirm the write or the volume's removal.
    }
  }
  return "unconfirmed";
}
