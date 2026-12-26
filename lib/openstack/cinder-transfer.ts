import type { Volume } from "@/types/openstack";
import { isAvailableDetachedVolume } from "./storage-lifecycle";

export const CINDER_TRANSFER_MICROVERSION = "3.59";

export function canRequestCinderTransfer(volume: {
  status: Volume["status"];
  attachments: readonly unknown[];
  encrypted: unknown;
}) {
  return volume.encrypted === false && isAvailableDetachedVolume(volume);
}
