import { z } from "zod";
import type { MutationResult } from "@/lib/mutations";
import type { OperationRequest, OperationScope } from "@/lib/operation-messages";
import { classifyMutationSubmission, type MutationSubmissionIssue } from "./mutation-submission";

export const MAX_GLANCE_DELETE_BATCH_SIZE = 50;
export const glanceDeleteImageId = z.uuid().toLowerCase();
export const glanceDeletedImageIds = z.array(glanceDeleteImageId)
  .min(1).max(MAX_GLANCE_DELETE_BATCH_SIZE)
  .refine((ids) => new Set(ids).size === ids.length);

type DeletedImage = { id: string };
type DeletionRequest = Extract<OperationRequest, { kind: "glance-image-delete" }>;

export function summarizeGlanceImageDeletion(
  scope: OperationScope,
  targets: readonly { id: string; name?: string | null }[],
  results: readonly PromiseSettledResult<MutationResult<DeletedImage>>[],
) {
  const confirmed: { id: string; name: string; requestId?: string }[] = [];
  const issues = new Map<string, MutationSubmissionIssue>();
  targets.forEach((target, index) => {
    const response = results[index];
    const submission = response ? classifyMutationSubmission(response, scope) : { state: "unconfirmed" } as const;
    if (submission.state !== "accepted") {
      issues.set(target.id, submission);
      return;
    }
    const receipt = submission.result;
    if (receipt.status !== "success" || receipt.data?.id !== target.id.toLowerCase()) {
      issues.set(target.id, { state: "unconfirmed" });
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
  return { deletedCount: confirmed.length, issues, notification };
}
