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

export type MutationSubmissionBatch = {
  confirmed: number;
  issues: ReadonlyMap<string, MutationSubmissionIssue>;
};

export function mutationSubmissionTargets<T extends { id: string }>(
  resources: readonly T[],
  previous: MutationSubmissionBatch | null,
): readonly T[] {
  if (!previous) return resources;
  return resources.filter(({ id }) => {
    const issue = previous.issues.get(id);
    return issue?.state === "rejected" && issue.retryable;
  });
}

export function mergeMutationSubmissionBatch(
  previous: MutationSubmissionBatch | null,
  attempted: readonly { id: string }[],
  confirmed: number,
  issues: ReadonlyMap<string, MutationSubmissionIssue>,
): MutationSubmissionBatch {
  const remaining = new Map(previous?.issues);
  for (const { id } of attempted) {
    const issue = issues.get(id);
    if (issue) remaining.set(id, issue);
    else remaining.delete(id);
  }
  return { confirmed: (previous?.confirmed ?? 0) + confirmed, issues: remaining };
}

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
