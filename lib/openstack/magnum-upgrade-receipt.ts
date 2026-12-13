import { z } from "zod";

export const magnumClusterId = z.uuid().toLowerCase();
export const magnumUpgradeTarget = z.object({
  previousTemplateId: magnumClusterId,
  targetTemplateId: magnumClusterId,
});
export type MagnumUpgradeTarget = z.infer<typeof magnumUpgradeTarget>;
