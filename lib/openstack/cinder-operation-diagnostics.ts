import type { OperationMessage } from "@/lib/operation-messages";
import { cinderMessageListHref } from "@/lib/resource-detail-paths";
import { parseCinderMessageFilter } from "./cinder-message-filter";

const cinderOperations = new Set<OperationMessage["kind"]>([
  "volume-create",
  "volume-delete",
  "volume-extend",
  "volume-retype",
  "volume-snapshot-create",
  "volume-snapshot-delete",
]);

export function cinderFailureDiagnostic(message: OperationMessage) {
  if (message.state !== "failed" || !cinderOperations.has(message.kind)) return;

  const request = parseCinderMessageFilter(message.requestId);
  const resource = parseCinderMessageFilter(message.resourceId);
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
