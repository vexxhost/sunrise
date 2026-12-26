import { z } from "zod";
import type { Volume } from "@/types/openstack";
import { isAvailableDetachedVolume } from "./storage-lifecycle";

export const CINDER_TRANSFER_MICROVERSION = "3.59";
export const cinderTransferId = z.uuid().toLowerCase();
export const cinderTransferKey = z
  .string()
  .regex(/^[A-Fa-f0-9]+$/)
  .max(255);
export const cinderTransferAcceptanceInput = z.strictObject({
  id: cinderTransferId,
  authKey: cinderTransferKey,
});

export function canRequestCinderTransfer(volume: {
  status: Volume["status"];
  attachments: readonly unknown[];
  encrypted: unknown;
}) {
  return volume.encrypted === false && isAvailableDetachedVolume(volume);
}
