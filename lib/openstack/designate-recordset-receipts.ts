import { z } from "zod";

export const recordsetZoneTarget = z.object({
  zoneId: z.uuid().toLowerCase(),
  zoneAccess: z.enum(["owned", "shared"]),
});

export const recordsetProvisioningTarget = recordsetZoneTarget.extend({
  operation: z.enum(["create", "update"]),
  version: z.int().nonnegative(),
});

export type RecordsetProvisioningReceipt = z.output<typeof recordsetProvisioningTarget> & {
  recordsetId: string;
  name: string;
};

export type RecordsetRemovalReceipt = z.output<typeof recordsetZoneTarget> & {
  operation: "delete";
  recordsetId: string;
  name: string;
};

export type RecordsetMutationReceipt = RecordsetProvisioningReceipt | RecordsetRemovalReceipt;
