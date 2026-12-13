import { z } from "zod";

export const magnumResizeCount = z.int().min(0).max(10_000);
export const magnumResizeTarget = z.object({
  clusterId: z.uuid().toLowerCase(),
  previousNodeCount: z.int().nonnegative(),
  nodeCount: magnumResizeCount,
  canVerifyFailure: z.boolean(),
});

export type MagnumResizeTarget = z.infer<typeof magnumResizeTarget>;
