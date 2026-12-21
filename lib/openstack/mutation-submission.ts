import {
  couldBeUnconfirmedOpenStackWrite,
  mutationScopeError,
  type MutationIssue,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";

export type MutationSubmissionIssue =
  | { state: "unconfirmed" }
  | { state: "rejected"; message: string; retryable: boolean };

export function classifyMutationSubmission<T, TIssue extends MutationIssue>(
  submission: PromiseSettledResult<MutationResult<T, TIssue>>,
  scope: MutationScope,
): MutationSubmissionIssue | { state: "accepted"; result: Extract<MutationResult<T, TIssue>, { ok: true }> } {
  if (submission.status === "rejected") return { state: "unconfirmed" };
  const result = submission.value;
  if (result.ok) {
    return result.scope.regionId !== scope.regionId || mutationScopeError(result.scope, scope)
      ? { state: "unconfirmed" }
      : { state: "accepted", result };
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
    retryable: error.requestAttempted !== false && error.retryable &&
      (error.status === 409 || error.status === 412 || error.status === 429),
  };
}
