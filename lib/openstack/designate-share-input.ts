import { z } from "zod";

export const zoneShareProjectId = z
  .string()
  .trim()
  .regex(
    /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i,
    "Enter a valid Keystone project ID.",
  )
  .transform((value) => value.replaceAll("-", "").toLowerCase());

export const zoneShareMutationSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("share"),
    targetProjectId: zoneShareProjectId,
  }),
  z.strictObject({
    operation: z.literal("revoke"),
    shareId: z.uuid().toLowerCase(),
  }),
]);

export type ZoneShareMutation = z.input<typeof zoneShareMutationSchema>;
