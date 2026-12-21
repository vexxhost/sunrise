import type { OperationMessage } from "@/lib/operation-messages";
import { cinderMessageListHref } from "@/lib/resource-detail-paths";
import { parseCinderMessageFilter } from "./cinder-message-filter";

const cinderOperations = new Set<OperationMessage["kind"]>([
  "volume-create",
  "volume-backup-create",
  "volume-backup-delete",
  "volume-backup-restore",
  "volume-delete",
  "volume-extend",
  "volume-retype",
  "volume-snapshot-create",
  "volume-snapshot-delete",
]);

export type CinderDeletionBatch = Extract<
  OperationMessage,
  { kind: "volume-delete-batch" | "volume-snapshot-delete-batch" | "volume-backup-delete-batch" }
>;

export function isCinderDeletionBatch(
  message: OperationMessage,
): message is CinderDeletionBatch {
  return (
    message.kind === "volume-delete-batch" ||
    message.kind === "volume-snapshot-delete-batch" ||
    message.kind === "volume-backup-delete-batch"
  );
}

export function isIncompleteCinderDeletionBatch(message: OperationMessage) {
  return isCinderDeletionBatch(message) &&
    (message.state === "failed" || message.state === "unverified");
}

export function cinderDiagnosticLink({
  requestId,
  resourceId,
}: Pick<OperationMessage, "requestId" | "resourceId">) {
  const request = parseCinderMessageFilter(requestId);
  const resource = parseCinderMessageFilter(resourceId);
  const search =
    request?.field === "request_id"
      ? request.value
      : resource?.field === "resource_uuid"
        ? resource.value
        : null;
  if (!search) return;

  return {
    href: cinderMessageListHref(search),
    actionLabel: "View service messages",
  };
}

export function cinderFailureDiagnostic(message: OperationMessage) {
  if (message.state !== "failed" || !cinderOperations.has(message.kind)) return;

  return cinderDiagnosticLink(message);
}
