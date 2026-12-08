import { normalizeMutationProjectId } from "@/lib/mutations";

export type OperationScope = { projectId: string; regionId: string };
export type OperationOutcome = "succeeded" | "failed" | "unverified";

export type OperationMessage = {
  key: string;
  scope: OperationScope;
  service: "compute";
  action: "launch";
  instanceId: string;
  name: string;
  requestId?: string;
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

export function operationKey(scope: OperationScope, instanceId: string) {
  return JSON.stringify([
    operationScopeKey(scope),
    "compute",
    "launch",
    instanceId,
  ]);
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

export function operationMessageTitle(state: OperationMessage["state"]) {
  switch (state) {
    case "pending":
      return "Instance launch requested";
    case "succeeded":
      return "Instance ready";
    case "failed":
      return "Instance launch failed";
    case "unverified":
      return "Instance launch not verified";
  }
}
