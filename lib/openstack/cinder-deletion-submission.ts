import {
  couldBeUnconfirmedOpenStackWrite,
  mutationScopeError,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";

export type CinderDeletionIssue =
  | { state: "unconfirmed" }
  | { state: "rejected"; message: string; retryable: boolean };

export function classifyCinderDeletionSubmission(
  submission: PromiseSettledResult<MutationResult<null>>,
  scope: MutationScope,
): CinderDeletionIssue | { state: "accepted"; requestId?: string } {
  if (submission.status === "rejected") return { state: "unconfirmed" };
  const result = submission.value;
  if (result.ok) {
    return result.scope.regionId !== scope.regionId || mutationScopeError(result.scope, scope)
      ? { state: "unconfirmed" }
      : { state: "accepted", requestId: result.requestId };
  }

  const { error } = result;
  if (
    couldBeUnconfirmedOpenStackWrite(error) ||
    (error.requestAttempted !== false && (error.status === 408 || error.code === "unknown"))
  ) {
    return { state: "unconfirmed" };
  }
  return {
    state: "rejected",
    message: error.message,
    retryable: error.retryable && (error.status === 409 || error.status === 412 || error.status === 429),
  };
}
