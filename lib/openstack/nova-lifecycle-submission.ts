import type { MutationError } from "@/lib/mutations";

export function novaLifecycleSubmissionFailure(error?: MutationError) {
  if (
    !error ||
    error.code === "network-error" ||
    error.code === "invalid-response" ||
    error.code === "service-error"
  ) {
    return {
      message:
        "The request could not be confirmed. Check instance Activity before trying again.",
      retryable: false,
    };
  }
  return {
    message: error.message,
    // Only an explicit rejection is safe to resubmit from the same dialog.
    retryable:
      error.retryable &&
      (error.status === 409 || error.status === 412 || error.status === 429),
  };
}
