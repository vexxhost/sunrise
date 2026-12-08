import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export type OperationScope = { projectId: string; regionId: string };
export type OperationObservation = "pending" | "succeeded" | "failed";
export type OperationOutcome =
  Exclude<OperationObservation, "pending"> | "unverified";

export type OperationRequest = {
  kind: "instance-launch" | "volume-create";
  resourceId: string;
  name: string;
  scope: OperationScope;
  requestId?: string;
};

export type OperationMessage = OperationRequest & {
  key: string;
  acceptedAt: number;
  state: "pending" | OperationOutcome;
  unread: boolean;
};

const HISTORY_LIMIT = 50;

export function operationScopeKey(scope: OperationScope) {
  return JSON.stringify([
    scope.regionId,
    normalizeMutationProjectId(scope.projectId),
  ]);
}

export function operationKey({ scope, kind, resourceId }: OperationRequest) {
  return JSON.stringify([operationScopeKey(scope), kind, resourceId]);
}

export function messagesForScope(
  messages: readonly OperationMessage[],
  scope: OperationScope | null,
) {
  const key = scope && operationScopeKey(scope);
  return messages.filter((message) => key === operationScopeKey(message.scope));
}

export function addOperationMessage(
  messages: OperationMessage[],
  message: OperationMessage,
) {
  return messages.some(({ key }) => key === message.key)
    ? messages
    : [message, ...messages];
}

export function settleOperationMessage(
  messages: OperationMessage[],
  key: string,
  outcome: OperationOutcome,
) {
  const target = messages.find((message) => message.key === key);
  if (!target || target.state !== "pending") return messages;
  let completed = 1;
  return [
    { ...target, state: outcome, unread: true },
    ...messages.filter(
      (message) =>
        message.key !== key &&
        (message.state === "pending" || completed++ < HISTORY_LIMIT),
    ),
  ];
}

export function operationMessageDetails({
  kind,
  resourceId,
  state,
}: OperationMessage) {
  const instance = kind === "instance-launch";
  const resource = instance ? "Instance" : "Volume";
  const action = instance ? "launch" : "creation";
  const showActivity = instance && state === "failed";
  const href = resourceDetailHref(instance ? "instance" : "volume", resourceId);
  return {
    title:
      state === "succeeded"
        ? `${resource} ready`
        : `${resource} ${action} ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
    serviceName: instance ? "Compute" : "Block Storage",
    href: showActivity ? href.replace(/\/overview$/, "/action-log") : href,
    actionLabel: showActivity
      ? "View activity"
      : instance
        ? "View instance"
        : "View volume",
  };
}
