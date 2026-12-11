import { z } from "zod";

// Bound each observation to a single Nova list page. Larger launches are unchanged.
export const MAX_OBSERVED_NOVA_LAUNCH_BATCH_SIZE = 50;
export const novaLaunchReservationId = z.string().regex(/^r-[A-Za-z0-9]{1,32}$/);
export const novaLaunchBatchSize = z.number().int().min(2).max(MAX_OBSERVED_NOVA_LAUNCH_BATCH_SIZE);
