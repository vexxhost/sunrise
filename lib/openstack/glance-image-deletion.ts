import { z } from "zod";
import { normalizeMutationProjectId, type MutationResult } from "@/lib/mutations";
import type { OperationRequest, OperationScope } from "@/lib/operation-messages";

export const MAX_GLANCE_DELETE_BATCH_SIZE = 50;
export const glanceDeleteImageId = z.uuid().toLowerCase();
export const glanceDeletedImageIds = z.array(glanceDeleteImageId)
  .min(1).max(MAX_GLANCE_DELETE_BATCH_SIZE)
  .refine((ids) => new Set(ids).size === ids.length);

type DeletedImage = { id: string };
type DeletionRequest = Extract<OperationRequest, { kind: "glance-image-delete" }>;

export function summarizeGlanceImageDeletion<T extends { id: string; name?: string | null }>(
  scope: OperationScope,
  targets: readonly T[],
  results: readonly PromiseSettledResult<MutationResult<DeletedImage>>[],
) {
  const confirmed: { id: string; name: string; requestId?: string }[] = [];
  const failed: { target: T; message: string }[] = [];
  const unconfirmed = "Could not confirm deletion. Check the image list before retrying.";
  targets.forEach((target, index) => {
    const result = results[index];
    if (result?.status !== "fulfilled") {
      failed.push({ target, message: unconfirmed });
      return;
    }
    const receipt = result.value;
    if (!receipt.ok) {
      failed.push({ target, message: receipt.error.message });
      return;
    }
    if (receipt.status !== "success" || receipt.data?.id !== target.id.toLowerCase() ||
        receipt.scope.regionId !== scope.regionId ||
        normalizeMutationProjectId(receipt.scope.projectId) !== normalizeMutationProjectId(scope.projectId)) {
      failed.push({ target, message: unconfirmed });
      return;
    }
    confirmed.push({ id: receipt.data.id, name: target.name || target.id, requestId: receipt.requestId });
  });

  const first = confirmed[0];
  const ids = glanceDeletedImageIds.safeParse(confirmed.map(({ id }) => id));
  const notification: DeletionRequest | undefined = first && ids.success ? {
    kind: "glance-image-delete",
    resourceId: first.id,
    imageIds: ids.data,
    name: ids.data.length === 1 ? first.name : "Bulk image deletion",
    ...(ids.data.length === 1 && { requestId: first.requestId }),
    scope,
  } : undefined;
  return { failed, notification };
}
