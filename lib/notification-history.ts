import { confirmedDeletionKeys, operationMessageDetails, type OperationMessage } from "@/lib/operation-messages";
import { isCinderDeletionBatch, isIncompleteCinderDeletionBatch } from "@/lib/openstack/cinder-operation-diagnostics";

export const notificationHistoryHref = "/notifications";
export const notificationPreviewLimit = 5;
export const notificationEntryParam = "entry";

export function notificationEntryHref(key: string) {
  return `${notificationHistoryHref}?${new URLSearchParams({ [notificationEntryParam]: key })}`;
}

export const notificationOutcomeLabels = {
  pending: "In progress",
  succeeded: "Succeeded",
  "review-required": "Review required",
  failed: "Failed",
  unverified: "Not verified",
} as const satisfies Record<OperationMessage["state"], string>;

export function notificationHistoryRows(messages: readonly OperationMessage[]) {
  const deletions = new Map<string, string>();
  for (const message of messages) {
    if (message.dismissed) continue;
    for (const key of confirmedDeletionKeys(message)) {
      if (!deletions.has(key)) deletions.set(key, message.key);
    }
  }
  return messages.map((message) => {
    const details = operationMessageDetails(message);
    const key = details.deletedResource?.key;
    const deletion = key ? deletions.get(key) : undefined;
    return {
      message,
      details: deletion ? { ...details, href: notificationEntryHref(deletion), actionLabel: "View deletion" } : details,
    };
  });
}

export type NotificationHistoryRow = ReturnType<typeof notificationHistoryRows>[number];

export function notificationPreviewAction({ message, details }: NotificationHistoryRow) {
  if (isIncompleteCinderDeletionBatch(message)) {
    return { href: notificationEntryHref(message.key), actionLabel: "View deletion details" };
  }
  return details.diagnostic ?? details;
}

export function filterNotificationHistory(
  rows: readonly NotificationHistoryRow[],
  { query, service, outcome, includeDismissed }: {
    query: string;
    service: string;
    outcome: string;
    includeDismissed: boolean;
  },
) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return rows.filter(({ message, details }) => {
    if ((!includeDismissed && message.dismissed) ||
        (service && details.serviceName !== service) ||
        (outcome && message.state !== outcome)) return false;
    if (!terms.length) return true;
    const text = [
      details.title, message.name, details.serviceName, notificationOutcomeLabels[message.state],
      details.reason, details.deletedResource?.label, message.resourceId, message.requestId,
      ...(isCinderDeletionBatch(message) ? message.targets.flatMap(({ id, requestId }) => [id, requestId]) : []),
      ...(message.kind === "glance-image-delete" ? message.imageIds : []),
    ].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
