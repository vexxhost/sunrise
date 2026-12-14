import { describe, expect, it } from "vitest";

import { mutationErrorForStatus } from "@/lib/mutations";
import { novaLifecycleSubmissionFailure } from "./nova-lifecycle-submission";

describe("Nova lifecycle submission failures", () => {
  it.each([409, 412, 429])(
    "allows explicit rejection %i to be retried",
    (status) => {
      const error = mutationErrorForStatus(status, "change the instance");
      expect(novaLifecycleSubmissionFailure(error)).toEqual({
        message: error.message,
        retryable: true,
      });
    },
  );

  it.each([400, 401, 403, 404])(
    "does not offer retry for HTTP %i",
    (status) => {
      const error = mutationErrorForStatus(status, "change the instance");
      expect(novaLifecycleSubmissionFailure(error)).toEqual({
        message: error.message,
        retryable: false,
      });
    },
  );

  it("does not retry a conflict detected by the current-state check", () => {
    expect(
      novaLifecycleSubmissionFailure({
        code: "conflict",
        message:
          "The lock reason changed. Review the current lock before unlocking.",
        retryable: false,
      }),
    ).toEqual({
      message:
        "The lock reason changed. Review the current lock before unlocking.",
      retryable: false,
    });
  });

  it("does not retry a request without a confirmed response", () => {
    for (const error of [
      undefined,
      mutationErrorForStatus(502, "change the instance"),
      {
        code: "network-error" as const,
        message: "Connection lost",
        retryable: true,
      },
      {
        code: "invalid-response" as const,
        message: "Unreadable response",
        retryable: true,
      },
    ]) {
      expect(novaLifecycleSubmissionFailure(error)).toMatchObject({
        message: expect.stringContaining("Check instance Activity"),
        retryable: false,
      });
    }
  });
});
