import type { MutationError } from "@/lib/mutations";

export function couldBeUnconfirmedNovaWrite(error: MutationError) {
  return (
    error.requestAttempted !== false &&
    (error.code === "network-error" ||
      error.code === "invalid-response" ||
      error.code === "service-error")
  );
}

export const unconfirmedNovaRebuildMessage =
  "Nova did not confirm the rebuild request. Check instance Activity before submitting it again.";

export const unconfirmedNovaInterfaceAttachmentMessage =
  "Nova did not confirm the attachment request. Check the instance interfaces before submitting it again.";

export const unconfirmedNovaIdentityMessage =
  "Nova did not confirm the save. Reload the current instance details before editing again.";
