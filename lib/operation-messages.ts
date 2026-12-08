import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export type OperationScope = { projectId: string; regionId: string };
export type OperationObservation = "pending" | "succeeded" | "failed";
export type OperationOutcome =
  Exclude<OperationObservation, "pending"> | "unverified";

const operationKinds = {
  "instance-launch": {
    resource: "Instance",
    action: "launch",
    successTitle: "Instance ready",
    serviceName: "Compute",
    detailKind: "instance",
    actionLabel: "View instance",
  },
  "volume-create": {
    resource: "Volume",
    action: "creation",
    successTitle: "Volume ready",
    serviceName: "Block Storage",
    detailKind: "volume",
    actionLabel: "View volume",
  },
  "load-balancer-create": {
    resource: "Load balancer",
    action: "creation",
    successTitle: "Load balancer provisioned",
    serviceName: "Load Balancing",
    detailKind: "load-balancer",
    actionLabel: "View load balancer",
  },
  "dns-zone-create": {
    resource: "DNS zone",
    action: "creation",
    successTitle: "DNS zone created",
    serviceName: "DNS",
    detailKind: "dns-zone",
    actionLabel: "View zone",
  },
} as const;

export type OperationRequest = {
  kind: keyof typeof operationKinds;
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
  const {
    resource,
    action,
    successTitle,
    serviceName,
    detailKind,
    actionLabel,
  } = operationKinds[kind];
  const showActivity = kind === "instance-launch" && state === "failed";
  const href = resourceDetailHref(detailKind, resourceId);
  return {
    title:
      state === "succeeded"
        ? successTitle
        : `${resource} ${action} ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
    serviceName,
    href: showActivity ? href.replace(/\/overview$/, "/action-log") : href,
    actionLabel: showActivity ? "View activity" : actionLabel,
  };
}
