import { z } from "zod";

export const MAX_NOVA_LIFECYCLE_BATCH_SIZE = 50;
export const novaLifecycleAction = z.enum([
  "shelve", "unshelve", "start", "stop", "reboot",
  "pause", "unpause", "suspend", "resume", "lock", "unlock",
  "delete",
]);
export const novaLifecycleReceipt = z.object({
  id: z.uuid().toLowerCase(),
  requestId: z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
});

export const novaLifecycleBatchTargets = z.array(novaLifecycleReceipt.extend({
  outcome: z.enum(["succeeded", "failed", "unverified"]).optional(),
  permanentlyDeleted: z.literal(true).optional(),
})).min(1).max(MAX_NOVA_LIFECYCLE_BATCH_SIZE)
  .refine((targets) => new Set(targets.map(({ id }) => id)).size === targets.length);

export const novaLifecycleBatchReceipt = z.object({
  action: novaLifecycleAction,
  targets: novaLifecycleBatchTargets,
});

export type NovaLifecycleBatchReceipt = z.output<typeof novaLifecycleBatchReceipt>;
export type NovaLifecycleBatchTarget = NovaLifecycleBatchReceipt["targets"][number];
export type NovaLifecycleBatchObservation = NovaLifecycleBatchTarget & {
  outcome: NonNullable<NovaLifecycleBatchTarget["outcome"]>;
};
export type NovaPermanentDeletion = { state: "succeeded"; permanentlyDeleted: true };
