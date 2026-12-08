import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { directBucketPath } from "@/lib/s3/direct-route";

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
  "manila-share-create": {
    resource: "Share",
    action: "creation",
    successTitle: "Share ready",
    serviceName: "Shared File System",
    detailKind: "share",
    actionLabel: "View share",
  },
  "s3-bucket-create": {
    resource: "Bucket",
    action: "creation",
    successTitle: "Bucket created",
    serviceName: "Object Storage",
    detailKind: "bucket",
    actionLabel: "View bucket",
  },
  "s3-upload": {
    resource: "Object",
    action: "upload",
    successTitle: "Upload complete",
    serviceName: "Object Storage",
    detailKind: "bucket",
    actionLabel: "View bucket",
  },
  "glance-image-upload": {
    resource: "Image",
    action: "upload",
    successTitle: "Image uploaded",
    serviceName: "Compute",
    detailKind: "image",
    actionLabel: "View image",
  },
} as const;

type AcknowledgedOperationKind =
  "s3-bucket-create" | "s3-upload" | "glance-image-upload";
type ObservedOperationKind = Exclude<
  keyof typeof operationKinds,
  AcknowledgedOperationKind
>;

export type OperationRequest = {
  resourceId: string;
  name: string;
  scope: OperationScope;
  requestId?: string;
} & (
  | { kind: ObservedOperationKind }
  | { kind: "s3-bucket-create" | "glance-image-upload" }
  | { kind: "s3-upload"; mode: "direct" | "proxy"; prefix: string }
);

export type OperationMessage = OperationRequest & {
  key: string;
  acceptedAt: number;
  state: "pending" | OperationOutcome;
  unread: boolean;
};
export type ObservedOperationMessage = Exclude<
  OperationMessage,
  { kind: AcknowledgedOperationKind }
>;

const HISTORY_LIMIT = 50;

export function isObservedOperation(
  request: OperationRequest,
): request is Extract<OperationRequest, { kind: ObservedOperationKind }> {
  return (
    request.kind !== "s3-bucket-create" &&
    request.kind !== "s3-upload" &&
    request.kind !== "glance-image-upload"
  );
}

export function operationScopeKey(scope: OperationScope) {
  return JSON.stringify([
    scope.regionId,
    normalizeMutationProjectId(scope.projectId),
  ]);
}

export function operationKey(
  { scope, kind, resourceId }: OperationRequest,
  occurrence?: number,
) {
  const identity = [operationScopeKey(scope), kind, resourceId];
  return JSON.stringify(
    occurrence === undefined ? identity : [...identity, occurrence],
  );
}

export function createOperationMessage(
  request: OperationRequest,
  acceptedAt: number,
  occurrence: number,
): OperationMessage {
  const complete = !isObservedOperation(request);
  const { requestId } = request;
  return {
    ...request,
    key: operationKey(request, complete ? occurrence : undefined),
    requestId:
      requestId && /^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)
        ? requestId
        : undefined,
    acceptedAt,
    state: complete ? "succeeded" : "pending",
    unread: complete,
  };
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
    : limitCompletedMessages([message, ...messages]);
}

function limitCompletedMessages(messages: OperationMessage[]) {
  let completed = 0;
  return messages.filter(
    ({ state }) => state === "pending" || completed++ < HISTORY_LIMIT,
  );
}

export function settleOperationMessage(
  messages: OperationMessage[],
  key: string,
  outcome: OperationOutcome,
) {
  const target = messages.find((message) => message.key === key);
  if (!target || target.state !== "pending") return messages;
  return limitCompletedMessages([
    { ...target, state: outcome, unread: true },
    ...messages.filter((message) => message.key !== key),
  ]);
}

export function operationMessageDetails(message: OperationMessage) {
  const { kind, resourceId, state } = message;
  const {
    resource,
    action,
    successTitle,
    serviceName,
    detailKind,
    actionLabel,
  } = operationKinds[kind];
  const showActivity = kind === "instance-launch" && state === "failed";
  let href = resourceDetailHref(detailKind, resourceId);
  if (message.kind === "s3-upload") {
    if (message.mode === "direct") {
      href = directBucketPath(resourceId, message.prefix);
    } else if (message.prefix) {
      href += `?${new URLSearchParams({ prefix: message.prefix })}`;
    }
  }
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
