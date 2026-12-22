import { describe, expect, it } from "vitest";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationError,
  type MutationResult,
} from "@/lib/mutations";
import {
  classifyMutationSubmission,
  mergeMutationSubmissionBatch,
  mutationSubmissionTargets,
  type MutationSubmissionIssue,
} from "./mutation-submission";

const scope = { projectId: "12345678123412341234123456789abc", regionId: "RegionOne" };
const classify = (result: MutationResult<null>) =>
  classifyMutationSubmission({ status: "fulfilled", value: result }, scope);
const failure = (status: number) => mutationFailure(mutationErrorForStatus(status, "change this resource"), scope);

describe("OpenStack mutation submission outcomes", () => {
  it("accepts a receipt only in the expected scope", () => {
    const success = (active = scope) => mutationSuccess({
      scope: active,
      data: null,
      requestId: "req-delete",
      message: "Deletion requested.",
    });
    expect(classify(success())).toMatchObject({ state: "accepted", result: { requestId: "req-delete" } });
    expect(classify(success({ ...scope, projectId: "12345678-1234-1234-1234-123456789abc" })))
      .toMatchObject({ state: "accepted", result: { requestId: "req-delete" } });
    expect(classify(success({ ...scope, projectId: "another-project" }))).toEqual({ state: "unconfirmed" });
    expect(classify(success({ ...scope, regionId: "RegionTwo" }))).toEqual({ state: "unconfirmed" });
  });

  it.each([409, 412, 429])("allows retry only for explicit transient HTTP %i rejection", (status) => {
    expect(classify(failure(status))).toMatchObject({ state: "rejected", retryable: true });
  });

  it.each([400, 401, 403, 404, 422])("keeps the HTTP %i rejection out of retry targets", (status) => {
    expect(classify(failure(status))).toMatchObject({ state: "rejected", retryable: false });
  });

  it.each([408, 500, 503, 504])("treats HTTP %i as unconfirmed, without showing a backend error", (status) => {
    expect(classify(failure(status))).toEqual({ state: "unconfirmed" });
  });

  it.each<MutationError["code"]>(["network-error", "invalid-response", "unknown"])(
    "does not allow replay after a %s response",
    (code) => {
      expect(classify(mutationFailure({ code, message: "Backend detail", retryable: true }, scope)))
        .toEqual({ state: "unconfirmed" });
    },
  );

  it("distinguishes a known preflight failure from an ambiguous write", () => {
    expect(classify(mutationFailure({
      code: "service-error", message: "Catalog unavailable.", retryable: true, requestAttempted: false,
    }, scope))).toEqual({ state: "rejected", message: "Catalog unavailable.", retryable: false });
  });

  it("does not retry a conflict detected by Nova's current-state check", () => {
    expect(classify(mutationFailure({
      code: "conflict", message: "The lock reason changed.", retryable: false,
    }, scope))).toEqual({ state: "rejected", message: "The lock reason changed.", retryable: false });
  });

  it("does not treat a rate-limited preflight read as a rejected write", () => {
    expect(classify(mutationFailure({
      ...mutationErrorForStatus(429, "read this instance"), requestAttempted: false,
    }, scope))).toMatchObject({ state: "rejected", retryable: false });
  });

  it("does not allow replay when the action throws", () => {
    expect(classifyMutationSubmission({ status: "rejected", reason: new Error("transport lost") }, scope))
      .toEqual({ state: "unconfirmed" });
  });
});

describe("mutation batch retries", () => {
  it("only retries explicit transient rejections and keeps untouched results across rounds", () => {
    const resources = ["confirmed", "conflict", "timeout", "denied"].map((id) => ({ id }));
    const issues = new Map<string, MutationSubmissionIssue>([
      ["conflict", { state: "rejected", message: "Conflict", retryable: true }],
      ["timeout", { state: "unconfirmed" }],
      ["denied", { state: "rejected", message: "Denied", retryable: false }],
    ]);
    expect(mutationSubmissionTargets(resources, null)).toEqual(resources);
    const first = mergeMutationSubmissionBatch(null, resources, 1, issues);
    const targets = mutationSubmissionTargets(resources, first);
    expect(targets).toEqual([{ id: "conflict" }]);
    const second = mergeMutationSubmissionBatch(first, targets, 1, new Map());
    expect(second.confirmed).toBe(2);
    expect([...second.issues]).toEqual([...issues].slice(1));
    expect(first.issues.has("conflict")).toBe(true);
    expect(mutationSubmissionTargets(resources, second)).toEqual([]);
  });
});
