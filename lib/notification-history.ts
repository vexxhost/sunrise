import { operationMessageDetails, volumeHistoryKey, type OperationMessage } from "@/lib/operation-messages";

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
    if (message.kind !== "volume-delete" || message.state !== "succeeded" || message.dismissed) continue;
    const key = volumeHistoryKey(message);
    if (key && !deletions.has(key)) deletions.set(key, message.key);
  }
  return messages.map((message) => {
    const details = operationMessageDetails(message);
    const key = details.resourceDeleted ? volumeHistoryKey(message) : undefined;
    const deletion = key ? deletions.get(key) : undefined;
    return {
      message,
      details: deletion ? { ...details, href: notificationEntryHref(deletion), actionLabel: "View deletion" } : details,
    };
  });
}

export type NotificationHistoryRow = ReturnType<typeof notificationHistoryRows>[number];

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
      details.reason, details.resourceDeleted ? "Resource deleted" : undefined, message.resourceId, message.requestId,
    ].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
