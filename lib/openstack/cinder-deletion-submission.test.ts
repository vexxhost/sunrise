import { describe, expect, it } from "vitest";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationError,
  type MutationResult,
} from "@/lib/mutations";
import { classifyCinderDeletionSubmission } from "./cinder-deletion-submission";

const scope = { projectId: "12345678123412341234123456789abc", regionId: "RegionOne" };
const classify = (result: MutationResult<null>) =>
  classifyCinderDeletionSubmission({ status: "fulfilled", value: result }, scope);
const failure = (status: number) => mutationFailure(mutationErrorForStatus(status, "delete a volume"), scope);

describe("Cinder deletion submission outcomes", () => {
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

  it("does not allow replay when the action throws", () => {
    expect(classifyCinderDeletionSubmission({ status: "rejected", reason: new Error("transport lost") }, scope))
      .toEqual({ state: "unconfirmed" });
  });
});
