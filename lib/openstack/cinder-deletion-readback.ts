import { unstable_rethrow } from "next/navigation";
import type { BatchOperationObservation } from "@/lib/operation-messages";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { checkStorageResourcesAbsence } from "./storage-resource-absence";

export function cinderDeletionOutcome(status: string) {
  switch (status.toLowerCase()) {
    case "deleted": return "succeeded";
    case "error_deleting": return "failed";
    default: return "pending";
  }
}

export function retryableDeletionRead(error: unknown) {
  const status = error instanceof OpenStackRequestError ? error.status : undefined;
  return error instanceof OpenStackConnectionError || status === 408 || status === 429 ||
    (status !== undefined && status >= 500);
}

export async function readCinderDeletionBatch<T extends { id: string; requestId?: string }>(
  resource: "volumes" | "snapshots",
  targets: T[],
  readDetail: (target: T) => Promise<BatchOperationObservation["outcome"] | "pending">,
  readInventory: (suffix: string) => Promise<unknown>,
) {
  const observations: BatchOperationObservation[] = [];
  const missing: T[] = [];
  const concurrency = 5;
  for (let index = 0; index < targets.length; index += concurrency) {
    await Promise.all(targets.slice(index, index + concurrency).map(async (target) => {
      try {
        const outcome = await readDetail(target);
        if (outcome !== "pending") observations.push({ id: target.id, requestId: target.requestId, outcome });
      } catch (error) {
        unstable_rethrow(error);
        if (error instanceof OpenStackRequestError && error.status === 404) missing.push(target);
        else if (!retryableDeletionRead(error)) {
          observations.push({ id: target.id, requestId: target.requestId, outcome: "unverified" });
        }
      }
    }));
  }
  if (missing.length) {
    try {
      const results = await checkStorageResourcesAbsence(readInventory, resource, missing.map(({ id }) => id), "marker");
      for (const { id, requestId } of missing) {
        const outcome = results.get(id);
        if (outcome && outcome !== "pending") observations.push({ id, requestId, outcome });
      }
    } catch (error) {
      unstable_rethrow(error);
      const status = error instanceof OpenStackRequestError ? error.status : undefined;
      if (status !== 404 && !retryableDeletionRead(error)) {
        observations.push(...missing.map(({ id, requestId }) => ({ id, requestId, outcome: "unverified" as const })));
      }
    }
  }
  return observations;
}
