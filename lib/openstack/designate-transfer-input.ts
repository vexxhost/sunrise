import { z } from "zod";
import { zoneShareProjectId } from "@/lib/openstack/designate-share-input";

export const transferId = z.uuid().toLowerCase();
export const transferKey = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9]+$/i);

export const zoneTransferMutationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("offer"),
    zoneId: transferId,
    targetProjectId: zoneShareProjectId,
  }),
  z.strictObject({ operation: z.literal("cancel"), requestId: transferId }),
  z.strictObject({
    operation: z.literal("accept"),
    requestId: transferId,
    key: transferKey,
  }),
]);

export type ZoneTransferMutation = z.input<typeof zoneTransferMutationSchema>;
