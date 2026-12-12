import { z } from "zod";

export const recordsetProvisioningTarget = z.object({
  zoneId: z.uuid().toLowerCase(),
  zoneAccess: z.enum(["owned", "shared"]),
  operation: z.enum(["create", "update"]),
  version: z.int().nonnegative(),
});

export type RecordsetProvisioningReceipt = z.output<typeof recordsetProvisioningTarget> & {
  recordsetId: string;
  name: string;
};
