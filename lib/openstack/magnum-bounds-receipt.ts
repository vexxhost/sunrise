import { z } from "zod";
import { magnumResizeCount } from "./magnum-resize-receipt";

export const magnumNodeGroupBounds = z.object({
  minNodeCount: magnumResizeCount,
  maxNodeCount: magnumResizeCount,
});
export const magnumBoundsTarget = magnumNodeGroupBounds.extend({
  clusterId: z.uuid().toLowerCase(),
});
export type MagnumBoundsTarget = z.infer<typeof magnumBoundsTarget>;
export type MagnumBoundsReceipt = MagnumBoundsTarget & { nodeGroupId: string };
