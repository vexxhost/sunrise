import { normalizeMutationProjectId } from "@/lib/mutations";
import { notificationServiceNames, type NotificationServiceName } from "@/lib/notification-preferences";
import type { VolumeBackupDeleteBatchTarget, VolumeDeleteBatchTarget, VolumeSnapshotDeleteBatchTarget } from "@/lib/openstack/cinder-deletion-receipts";
import { cinderFailureDiagnostic } from "@/lib/openstack/cinder-operation-diagnostics";
import type { CinderVolumeExtendTarget } from "@/lib/openstack/cinder-volume-extend-receipt";
import type { CinderVolumeRetypeTarget } from "@/lib/openstack/cinder-volume-retype-receipt";
import type { RecordsetProvisioningReceipt, RecordsetRemovalReceipt } from "@/lib/openstack/designate-recordset-receipts";
import type { MagnumBoundsTarget } from "@/lib/openstack/magnum-bounds-receipt";
import type { MagnumResizeTarget } from "@/lib/openstack/magnum-resize-receipt";
import type { MagnumUpgradeTarget } from "@/lib/openstack/magnum-upgrade-receipt";
import { loadBalancerListenerPath, loadBalancerPoolPath } from "@/lib/openstack/octavia";
import { novaActivityHref } from "@/lib/openstack/nova-activity";
import { instanceInterfaceHref, instanceTabHref } from "@/lib/openstack/nova-instance-navigation";
import type { NovaLifecycleBatchReceipt, NovaPermanentDeletion } from "@/lib/openstack/nova-lifecycle-receipts";
import { resourceDetailHref, volumeAttachmentsHref, volumeBackupsHref, volumeInventoryHref, zoneRecordsetsHref } from "@/lib/resource-detail-paths";
import { directBucketPath } from "@/lib/s3/direct-route";

export type OperationScope = { projectId: string; regionId: string };
export type OperationObservation = "pending" | "succeeded" | "failed";
export type OperationOutcome =
  Exclude<OperationObservation, "pending"> | "unverified" | "review-required";
export type OperationFailure = {
  state: "failed";
  reason?: "nova-no-valid-host";
  batch?: { failedCount: number; failedInstanceId: string };
};
export type OperationSettlement = OperationOutcome | OperationFailure | NovaPermanentDeletion;
export type OperationReadback = "pending" | OperationSettlement;

const operationKinds = {
  "instance-launch": {
    resource: "Instance",
    action: "launch",
    successTitle: "Instance ready",
    serviceName: notificationServiceNames.compute,
    detailKind: "instance",
    actionLabel: "View instance",
  },
  "volume-create": {
    resource: "Volume",
    action: "creation",
    successTitle: "Volume ready",
    serviceName: notificationServiceNames.volume,
    detailKind: "volume",
    actionLabel: "View volume",
  },
  "volume-snapshot-create": {
    resource: "Volume snapshot",
    action: "creation",
    successTitle: "Volume snapshot ready",
    serviceName: notificationServiceNames.volume,
    detailKind: "instance-snapshot",
    actionLabel: "View snapshot",
  },
  "load-balancer-create": {
    resource: "Load balancer",
    action: "creation",
    successTitle: "Load balancer provisioned",
    serviceName: notificationServiceNames["load-balancer"],
    detailKind: "load-balancer",
    actionLabel: "View load balancer",
  },
  "dns-zone-create": {
    resource: "DNS zone",
    action: "creation",
    successTitle: "DNS zone created",
    serviceName: notificationServiceNames.dns,
    detailKind: "dns-zone",
    actionLabel: "View zone",
  },
  "magnum-cluster-create": {
    resource: "Cluster",
    action: "creation",
    successTitle: "Cluster created",
    serviceName: notificationServiceNames["container-infra"],
    detailKind: "cluster",
    actionLabel: "View cluster",
  },
  "manila-share-create": {
    resource: "Share",
    action: "creation",
    successTitle: "Share ready",
    serviceName: notificationServiceNames.share,
    detailKind: "share",
    actionLabel: "View share",
  },
  "share-snapshot-create": {
    resource: "Share snapshot",
    action: "creation",
    successTitle: "Share snapshot ready",
    serviceName: notificationServiceNames.share,
    detailKind: "share-snapshot",
    actionLabel: "View snapshot",
  },
  "s3-bucket-create": {
    resource: "Bucket",
    action: "creation",
    successTitle: "Bucket created",
    serviceName: notificationServiceNames["object-storage"],
    detailKind: "bucket",
    actionLabel: "View bucket",
  },
  "s3-upload": {
    resource: "Object",
    action: "upload",
    successTitle: "Upload complete",
    serviceName: notificationServiceNames["object-storage"],
    detailKind: "bucket",
    actionLabel: "View bucket",
  },
  "glance-image-upload": {
    resource: "Image",
    action: "upload",
    successTitle: "Image uploaded",
    serviceName: notificationServiceNames.image,
    detailKind: "image",
    actionLabel: "View image",
  },
} as const;

export type StorageSnapshotDeleteKind = "volume-snapshot-delete" | "share-snapshot-delete";
type BatchOperationKind = "instance-lifecycle-batch" | "volume-delete-batch" | "volume-snapshot-delete-batch" | "volume-backup-delete-batch";
export type StorageSnapshotOperationKind =
  | "volume-snapshot-create"
  | "share-snapshot-create"
  | StorageSnapshotDeleteKind;

export function isStorageSnapshotDeletion(kind: string): kind is StorageSnapshotDeleteKind {
  return kind === "volume-snapshot-delete" || kind === "share-snapshot-delete";
}
type OctaviaComponentDeleteKind =
  | "octavia-listener-delete" | "octavia-pool-delete"
  | "octavia-member-delete" | "octavia-health-monitor-delete"
  | "octavia-l7-policy-delete" | "octavia-l7-rule-delete";

export function isOctaviaComponentDeletion(kind: string): kind is OctaviaComponentDeleteKind {
  return kind === "octavia-listener-delete" || kind === "octavia-pool-delete" ||
    kind === "octavia-member-delete" || kind === "octavia-health-monitor-delete" ||
    kind === "octavia-l7-policy-delete" || kind === "octavia-l7-rule-delete";
}

export type OctaviaComponentTarget =
  | { kind: "octavia-listener-create" | "octavia-pool-create" | "octavia-listener-delete" | "octavia-pool-delete"; loadBalancerId: string }
  | {
    kind: "octavia-member-create" | "octavia-health-monitor-create" | "octavia-member-delete" | "octavia-health-monitor-delete";
    loadBalancerId: string;
    poolId: string;
  }
  | { kind: "octavia-l7-policy-create" | "octavia-l7-policy-delete"; loadBalancerId: string; listenerId: string }
  | { kind: "octavia-l7-rule-create" | "octavia-l7-rule-delete"; loadBalancerId: string; listenerId: string; policyId: string };
type OctaviaComponentOperationKind = OctaviaComponentTarget["kind"];

export const instanceLifecycleOperations = {
  "instance-shelve": { action: "shelve", success: "shelved" },
  "instance-unshelve": { action: "unshelve", success: "unshelved" },
  "instance-rebuild": { action: "rebuild", success: "rebuilt" },
  "instance-start": { action: "start", success: "started" },
  "instance-stop": { action: "stop", success: "stopped" },
  "instance-reboot": { action: "reboot", success: "rebooted" },
  "instance-pause": { action: "pause", success: "paused" },
  "instance-unpause": { action: "unpause", success: "unpaused" },
  "instance-suspend": { action: "suspend", success: "suspended" },
  "instance-resume": { action: "resume", success: "resumed" },
  "instance-lock": { action: "lock", success: "locked" },
  "instance-unlock": { action: "unlock", success: "unlocked" },
  "instance-delete": { action: "delete", success: "deleted" },
} as const;
type InstanceLifecycleKind = keyof typeof instanceLifecycleOperations;
export type SimpleInstanceLifecycleKind = Exclude<InstanceLifecycleKind, "instance-rebuild">;

export function isInstanceLifecycleKind(kind: string): kind is InstanceLifecycleKind {
  return Object.hasOwn(instanceLifecycleOperations, kind);
}

type MagnumTemplateOperationKind = "magnum-template-create" | "magnum-template-update" | "magnum-template-delete";
type AcknowledgedOperationKind =
  "s3-bucket-create" | "s3-bucket-delete" | "s3-upload" | "glance-image-upload" | "glance-image-delete" |
  "dns-recordset-delete" | "barbican-order-delete" | MagnumTemplateOperationKind;
type MagnumNodeGroupChangeKind =
  "magnum-node-group-delete" | "magnum-node-group-resize" | "magnum-node-group-bounds";

export function isMagnumNodeGroupChangeKind(kind: string): kind is MagnumNodeGroupChangeKind {
  return kind === "magnum-node-group-delete" || kind === "magnum-node-group-resize" || kind === "magnum-node-group-bounds";
}

type ObservedOperationKind =
  | Exclude<keyof typeof operationKinds, AcknowledgedOperationKind>
  | "instance-launch-batch"
  | BatchOperationKind
  | "instance-snapshot-create"
  | "instance-resize"
  | InstanceLifecycleKind
  | "share-resize"
  | "share-recycle-change"
  | "share-delete"
  | "load-balancer-delete"
  | "share-access-change"
  | "dns-zone-import"
  | "dns-zone-delete"
  | "dns-zone-export"
  | "dns-recordset-change"
  | "magnum-node-group-create"
  | "magnum-cluster-delete"
  | "magnum-cluster-upgrade"
  | MagnumNodeGroupChangeKind
  | "barbican-order-create"
  | "volume-attachment-change"
  | "volume-delete"
  | "volume-backup-create"
  | "volume-backup-delete"
  | "volume-backup-restore"
  | "volume-extend"
  | "volume-retype"
  | "instance-interface-change"
  | StorageSnapshotDeleteKind
  | OctaviaComponentOperationKind;

export type OperationRequest = {
  resourceId: string;
  name: string;
  scope: OperationScope;
  requestId?: string;
} & (
  | { kind: Exclude<ObservedOperationKind, "instance-launch-batch" | BatchOperationKind | "instance-snapshot-create" | "instance-resize" | InstanceLifecycleKind | "share-resize" | "share-recycle-change" | "share-access-change" | "dns-zone-import" | "dns-zone-export" | "dns-recordset-change" | "magnum-cluster-create" | "magnum-node-group-create" | "magnum-cluster-delete" | "magnum-cluster-upgrade" | MagnumNodeGroupChangeKind | "barbican-order-create" | "volume-attachment-change" | "volume-backup-create" | "volume-backup-delete" | "volume-extend" | "volume-retype" | "instance-interface-change" | StorageSnapshotOperationKind | OctaviaComponentOperationKind> }
  | { kind: "instance-launch-batch"; instanceCount: number }
  | ({ kind: "instance-lifecycle-batch" } & NovaLifecycleBatchReceipt)
  | { kind: "volume-delete-batch"; targets: VolumeDeleteBatchTarget[] }
  | { kind: "volume-snapshot-delete-batch"; targets: VolumeSnapshotDeleteBatchTarget[] }
  | { kind: "volume-backup-delete-batch"; targets: VolumeBackupDeleteBatchTarget[] }
  | { kind: "instance-snapshot-create"; instanceId: string; bootVolumeId: string | null }
  | { kind: "instance-resize"; flavorId: string }
  | { kind: SimpleInstanceLifecycleKind }
  | { kind: "instance-rebuild"; imageId: string; bootVolumeId?: string }
  | { kind: "share-resize"; size: number; direction: "extend" | "shrink" }
  | { kind: "share-recycle-change"; action: "recycle" | "restore" }
  | { kind: "share-access-change"; action: "grant" | "revoke"; shareId: string }
  | { kind: "dns-zone-import" }
  | { kind: "dns-zone-export"; zoneId: string }
  | ({ kind: "dns-recordset-change" } & Omit<RecordsetProvisioningReceipt, "recordsetId" | "name">)
  | ({ kind: "dns-recordset-delete" } & Pick<RecordsetRemovalReceipt, "zoneId" | "zoneAccess">)
  | { kind: "magnum-cluster-create"; timeoutMinutes: number }
  | { kind: "magnum-node-group-create"; clusterId: string }
  | { kind: "magnum-cluster-delete"; canVerifyFailure: boolean }
  | { kind: "magnum-node-group-delete"; clusterId: string; canVerifyFailure: boolean }
  | ({ kind: "magnum-cluster-upgrade" } & MagnumUpgradeTarget)
  | ({ kind: "magnum-node-group-resize" } & MagnumResizeTarget)
  | ({ kind: "magnum-node-group-bounds" } & MagnumBoundsTarget)
  | { kind: "barbican-order-create"; orderType: "key" | "asymmetric" }
  | { kind: "barbican-order-delete" }
  | { kind: MagnumTemplateOperationKind }
  | { kind: "volume-attachment-change"; action: "attach" | "detach"; serverId: string }
  | ({ kind: "volume-extend" } & CinderVolumeExtendTarget)
  | ({ kind: "volume-retype" } & CinderVolumeRetypeTarget)
  | { kind: "instance-interface-change"; action: "attach" | "detach"; ports: { portId: string; requestId: string }[] }
  | { kind: StorageSnapshotOperationKind; sourceId: string }
  | { kind: "volume-backup-create"; sourceId: string; incremental?: boolean }
  | { kind: "volume-backup-delete"; sourceId: string | null; backupName: string | null }
  | OctaviaComponentTarget
  | { kind: "s3-bucket-create" | "glance-image-upload" }
  | { kind: "s3-bucket-delete"; unconfirmed?: true }
  | { kind: "glance-image-delete"; imageIds: string[] }
  | { kind: "s3-upload"; mode: "direct" | "proxy"; prefix: string }
);

export type OperationMessage = OperationRequest & {
  key: string;
  acceptedAt: number;
  completedAt?: number;
  state: "pending" | OperationOutcome;
  unread: boolean;
  dismissed?: boolean;
  deletedResources?: DeletionResourceKind[];
  bucketDeletedBy?: string;
  bucketRemovalUnconfirmedBy?: string;
  bucketRemovalCheckStopped?: true;
  permanentlyDeleted?: true;
  failure?: OperationFailure;
};
export type ObservedOperationMessage = Exclude<
  OperationMessage,
  { kind: AcknowledgedOperationKind }
>;
export type OperationRegistrationOptions = {
  bucketLinksBeforeDelete?: ReadonlySet<string>;
  verifiedBucketRemovalKey?: string;
};
export type BatchOperationMessage = Extract<OperationMessage, { kind: BatchOperationKind }>;
export type BatchOperationObservation = Omit<VolumeDeleteBatchTarget, "outcome"> & {
  outcome: NonNullable<VolumeDeleteBatchTarget["outcome"]>;
  permanentlyDeleted?: true;
};

export function isBatchOperation(message: OperationMessage): message is BatchOperationMessage {
  return message.kind === "instance-lifecycle-batch" || message.kind === "volume-delete-batch" ||
    message.kind === "volume-snapshot-delete-batch" || message.kind === "volume-backup-delete-batch";
}

const HISTORY_LIMIT = 50;
export const DEFAULT_OPERATION_POLL_INTERVAL = 5_000;

export function operationReadbackTiming(request: OperationRequest) {
  const minute = 60_000;
  switch (request.kind) {
    case "magnum-cluster-create": {
      const { timeoutMinutes } = request;
      const timeout = Number.isInteger(timeoutMinutes) && timeoutMinutes > 0
        ? Math.min(timeoutMinutes, 1_440)
        : 60;
      return { interval: 20_000, deadline: (timeout + 5) * minute };
    }
    case "magnum-node-group-create":
    case "magnum-cluster-delete":
    case "magnum-node-group-delete":
    case "magnum-cluster-upgrade":
    case "magnum-node-group-resize":
      return { interval: 20_000, deadline: 60 * minute };
    case "volume-backup-create":
    case "volume-backup-delete":
    case "volume-backup-delete-batch":
    case "volume-backup-restore":
      return { interval: 10_000, deadline: 60 * minute };
    case "magnum-node-group-bounds":
    case "volume-retype":
      return { interval: 5_000, deadline: 2 * minute };
    default:
      return { interval: DEFAULT_OPERATION_POLL_INTERVAL, deadline: 10 * minute };
  }
}

export function isObservedOperation(
  request: OperationRequest,
): request is Extract<OperationRequest, { kind: ObservedOperationKind }> {
  return (
    request.kind !== "s3-bucket-create" &&
    request.kind !== "s3-bucket-delete" &&
    request.kind !== "s3-upload" &&
    request.kind !== "glance-image-upload" &&
    request.kind !== "glance-image-delete" &&
    request.kind !== "dns-recordset-delete" &&
    request.kind !== "barbican-order-delete" &&
    request.kind !== "magnum-template-create" &&
    request.kind !== "magnum-template-update" &&
    request.kind !== "magnum-template-delete"
  );
}

export function operationScopeKey(scope: OperationScope) {
  return JSON.stringify([
    scope.regionId,
    normalizeMutationProjectId(scope.projectId),
  ]);
}

export function operationKey(
  { scope, kind, resourceId, clusterId }: Pick<OperationRequest, "scope" | "kind" | "resourceId"> & { clusterId?: string },
  occurrence?: number | string,
) {
  const resource = isMagnumNodeGroupChangeKind(kind)
    ? JSON.stringify([clusterId, resourceId]) : resourceId;
  const identity = [operationScopeKey(scope), kind, resource];
  return JSON.stringify(
    occurrence === undefined ? identity : [...identity, occurrence],
  );
}

function isResize(request: OperationRequest) {
  return request.kind === "instance-resize" || request.kind === "share-resize" || request.kind === "volume-extend";
}

export function createOperationMessage(
  request: OperationRequest,
  acceptedAt: number,
  occurrence: number | string,
): OperationMessage {
  const complete = !isObservedOperation(request);
  const unconfirmed = request.kind === "s3-bucket-delete" && request.unconfirmed;
  const repeatable = isResize(request) || isInstanceLifecycleKind(request.kind) ||
    request.kind === "volume-attachment-change" || request.kind === "volume-delete" || request.kind === "volume-backup-delete" || request.kind === "volume-retype" || request.kind === "instance-interface-change" ||
    request.kind === "share-delete" || request.kind === "share-recycle-change" || request.kind === "load-balancer-delete" ||
    request.kind === "magnum-cluster-delete" || request.kind === "magnum-cluster-upgrade" || isMagnumNodeGroupChangeKind(request.kind) ||
    request.kind === "share-access-change" || request.kind === "dns-recordset-change" || request.kind === "dns-zone-delete" ||
    isStorageSnapshotDeletion(request.kind) || isOctaviaComponentDeletion(request.kind);
  const requestId = request.requestId && /^[a-zA-Z0-9._:-]{1,128}$/.test(request.requestId)
    ? request.requestId : undefined;
  return {
    ...request,
    key: operationKey(request, complete ? occurrence : repeatable ? requestId ?? occurrence : undefined),
    requestId,
    acceptedAt,
    ...(complete ? { completedAt: acceptedAt } : {}),
    state: unconfirmed ? "unverified" : complete ? "succeeded" : "pending",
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

export const deletionResourceKinds = [
  "volume", "volume-backup", "volume-snapshot", "share-snapshot", "instance", "share", "image", "load-balancer", "dns-zone", "dns-recordset", "barbican-order",
  "magnum-cluster", "magnum-node-group", "magnum-template",
  "octavia-listener", "octavia-pool", "octavia-member", "octavia-health-monitor", "octavia-l7-policy", "octavia-l7-rule",
] as const;
type DeletionResourceKind = typeof deletionResourceKinds[number];
type OctaviaBackendDeletionTarget = {
  kind: "octavia-member" | "octavia-health-monitor"; id: string; loadBalancerId: string; poolId: string;
};
type OctaviaRoutingDeletionTarget = { id: string; loadBalancerId: string; listenerId: string } & (
  { kind: "octavia-l7-policy" } | { kind: "octavia-l7-rule"; policyId: string }
);
type OctaviaChildDeletionTarget =
  | { kind: "octavia-listener" | "octavia-pool"; id: string; loadBalancerId: string }
  | OctaviaBackendDeletionTarget | OctaviaRoutingDeletionTarget;
type MagnumNodeGroupDeletionTarget = { kind: "magnum-node-group"; id: string; clusterId: string };
type DeletionTarget = { kind: "volume" | "volume-backup" | "instance" | "share" | "image" | "load-balancer" | "dns-zone" | "barbican-order" | "magnum-cluster" | "magnum-template"; id: string }
  | { kind: "volume-snapshot" | "share-snapshot"; id: string; sourceId: string }
  | ({ kind: "dns-recordset"; id: string } & Pick<RecordsetRemovalReceipt, "zoneId" | "zoneAccess">)
  | OctaviaChildDeletionTarget
  | MagnumNodeGroupDeletionTarget;

function magnumNodeGroupsHref(clusterId: string) {
  return resourceDetailHref("cluster", clusterId).replace(/\/overview$/, "/node-groups");
}

function magnumNodeGroupTarget(
  message: Extract<OperationMessage, { kind: "magnum-node-group-create" | MagnumNodeGroupChangeKind }>,
): MagnumNodeGroupDeletionTarget {
  return { kind: "magnum-node-group", id: message.resourceId, clusterId: message.clusterId };
}

function magnumNodeGroupHref({ clusterId, id }: MagnumNodeGroupDeletionTarget) {
  return `${magnumNodeGroupsHref(clusterId)}/${encodeURIComponent(id)}`;
}

function dnsRecordsetTarget(message: Extract<OperationMessage, { kind: "dns-recordset-change" | "dns-recordset-delete" }>) {
  return { kind: "dns-recordset", id: message.resourceId, zoneId: message.zoneId, zoneAccess: message.zoneAccess } as const;
}

function octaviaBackendLink({ kind, id, loadBalancerId, poolId }: OctaviaBackendDeletionTarget) {
  const member = kind === "octavia-member";
  const pool = loadBalancerPoolPath(loadBalancerId, poolId);
  return {
    detailHref: `${pool}#${member ? `member-${encodeURIComponent(id)}` : "health-monitor"}`,
    detailAction: member ? "View member" : "View health monitor",
    href: member ? `${pool}#members` : pool,
    actionLabel: member ? "View members" : "View pool",
    label: member ? "Member removed" : "Health monitor removed",
  };
}

function octaviaRoutingLink(target: OctaviaRoutingDeletionTarget) {
  const listener = loadBalancerListenerPath(target.loadBalancerId, target.listenerId);
  const id = encodeURIComponent(target.id);
  return target.kind === "octavia-l7-rule" ? {
    detailHref: `${listener}#l7-rule-${id}`,
    detailAction: "View rule",
    href: `${listener}#l7-policy-${encodeURIComponent(target.policyId)}`,
    actionLabel: "View policy",
    label: "Routing rule removed",
  } : {
    detailHref: `${listener}#l7-policy-${id}`,
    detailAction: "View policy",
    href: `${listener}#l7-policies`,
    actionLabel: "View policies",
    label: "Routing policy removed",
  };
}

function octaviaChildLink(target: OctaviaChildDeletionTarget) {
  if ("poolId" in target) return octaviaBackendLink(target);
  if ("listenerId" in target) return octaviaRoutingLink(target);
  const { kind, id, loadBalancerId } = target;
  const listener = kind === "octavia-listener";
  return {
    detailHref: (listener ? loadBalancerListenerPath : loadBalancerPoolPath)(loadBalancerId, id),
    detailAction: listener ? "View listener" : "View pool",
    href: resourceDetailHref("load-balancer", loadBalancerId),
    actionLabel: "View load balancer",
    label: listener ? "Listener removed" : "Pool removed",
  };
}

const deletionDestinations = {
  volume: { detailKind: "volume", href: "/compute/volumes", actionLabel: "View volumes", label: "Resource deleted" },
  "volume-backup": { href: "/compute/backups", actionLabel: "View backups", label: "Backup deleted" },
  "volume-snapshot": { detailKind: "instance-snapshot", href: "/compute/snapshots", actionLabel: "View snapshots", label: "Resource deleted" },
  "share-snapshot": { detailKind: "share-snapshot", href: "/shared-file-systems/snapshots", actionLabel: "View snapshots", label: "Snapshot removed" },
  instance: { detailKind: "instance", href: "/compute/instances", actionLabel: "View instances", label: "Resource deleted" },
  share: { detailKind: "share", href: "/shared-file-systems/shares", actionLabel: "View shares", label: "Share removed" },
  image: { detailKind: "image", href: "/compute/images", actionLabel: "View images", label: "Resource deleted" },
  "load-balancer": {
    detailKind: "load-balancer", href: "/networking/load-balancers", actionLabel: "View load balancers", label: "Load balancer removed",
  },
  "dns-zone": { detailKind: "dns-zone", href: "/dns/zones", actionLabel: "View zones", label: "Zone removed" },
  "barbican-order": { detailKind: "secret-order", href: "/key-manager/orders", actionLabel: "View orders", label: "Order removed" },
  "magnum-cluster": { detailKind: "cluster", href: "/kubernetes/clusters", actionLabel: "View clusters", label: "Cluster removed" },
  "magnum-template": {
    detailKind: "cluster-template", href: "/kubernetes/templates", actionLabel: "View templates", label: "Template removed",
  },
} as const;

function instanceBatchActivityTarget(message: Extract<OperationMessage, { kind: "instance-lifecycle-batch" }>) {
  return message.state === "failed" && message.action !== "delete"
    ? message.targets.find(({ outcome }) => outcome === "failed")
    : undefined;
}

function potentialDeletionLinks(message: OperationMessage): DeletionTarget[] {
  const { resourceId: id } = message;
  switch (message.kind) {
    case "instance-launch":
    case "instance-resize":
    case "instance-interface-change":
      return [{ kind: "instance", id }];
    case "instance-snapshot-create":
      return [{ kind: "instance", id: message.instanceId }, { kind: "image", id }];
    case "glance-image-upload":
      return [{ kind: "image", id }];
    case "barbican-order-create":
      return [{ kind: "barbican-order", id }];
    case "magnum-cluster-create":
    case "magnum-cluster-upgrade":
      return [{ kind: "magnum-cluster", id }];
    case "magnum-template-create":
    case "magnum-template-update":
      return [{ kind: "magnum-template", id }];
    case "magnum-node-group-create":
    case "magnum-node-group-resize":
    case "magnum-node-group-bounds":
    case "magnum-node-group-delete": {
      const parent: DeletionTarget = { kind: "magnum-cluster", id: message.clusterId };
      return message.kind !== "magnum-node-group-delete" || message.state === "failed"
        ? [parent, magnumNodeGroupTarget(message)]
        : [parent];
    }
    case "magnum-cluster-delete":
      return message.state === "failed" ? [{ kind: "magnum-cluster", id }] : [];
    case "load-balancer-create":
      return [{ kind: "load-balancer", id }];
    case "dns-zone-create":
      return [{ kind: "dns-zone", id }];
    case "dns-zone-delete":
      return message.state === "failed" ? [{ kind: "dns-zone", id }] : [];
    case "dns-zone-export":
      return [{ kind: "dns-zone", id: message.zoneId }];
    case "dns-recordset-change":
    case "dns-recordset-delete": {
      const parents: DeletionTarget[] = message.zoneAccess === "owned" ? [{ kind: "dns-zone", id: message.zoneId }] : [];
      return message.kind === "dns-recordset-change" ? [...parents, dnsRecordsetTarget(message)] : parents;
    }
    case "load-balancer-delete":
      return message.state === "failed" ? [{ kind: "load-balancer", id }] : [];
    case "octavia-listener-create":
    case "octavia-pool-create":
    case "octavia-listener-delete":
    case "octavia-pool-delete": {
      const { kind, loadBalancerId, state } = message;
      const parent: DeletionTarget = { kind: "load-balancer", id: loadBalancerId };
      return isOctaviaComponentDeletion(kind) && state !== "failed" ? [parent] : [
        parent,
        { kind: kind === "octavia-listener-create" || kind === "octavia-listener-delete"
          ? "octavia-listener" : "octavia-pool", id, loadBalancerId },
      ];
    }
    case "octavia-member-create":
    case "octavia-health-monitor-create":
    case "octavia-member-delete":
    case "octavia-health-monitor-delete": {
      const { kind, state, loadBalancerId, poolId } = message;
      const parents: DeletionTarget[] = [
        { kind: "load-balancer", id: loadBalancerId },
        { kind: "octavia-pool", id: poolId, loadBalancerId },
      ];
      return isOctaviaComponentDeletion(kind) && state !== "failed" ? parents : [
        ...parents,
        { kind: kind === "octavia-member-create" || kind === "octavia-member-delete"
          ? "octavia-member" : "octavia-health-monitor", id, loadBalancerId, poolId },
      ];
    }
    case "octavia-l7-policy-create":
    case "octavia-l7-policy-delete":
    case "octavia-l7-rule-create":
    case "octavia-l7-rule-delete": {
      const { kind, state, loadBalancerId, listenerId } = message;
      const rule = "policyId" in message;
      const parents: DeletionTarget[] = [
        { kind: "load-balancer", id: loadBalancerId },
        { kind: "octavia-listener", id: listenerId, loadBalancerId },
      ];
      if (rule || !isOctaviaComponentDeletion(kind) || state === "failed") {
        parents.push({ kind: "octavia-l7-policy", id: rule ? message.policyId : id, loadBalancerId, listenerId });
      }
      if (rule && (kind === "octavia-l7-rule-create" || state === "failed")) {
        parents.push({ kind: "octavia-l7-rule", id, loadBalancerId, listenerId, policyId: message.policyId });
      }
      return parents;
    }
    case "instance-launch-batch": {
      const failedId = message.failure?.batch?.failedInstanceId;
      return failedId ? [{ kind: "instance", id: failedId }] : [];
    }
    case "instance-lifecycle-batch": {
      const target = instanceBatchActivityTarget(message);
      return target ? [{ kind: "instance", id: target.id }] : [];
    }
    case "volume-create":
    case "volume-backup-restore":
    case "volume-extend":
    case "volume-retype":
      return [{ kind: "volume", id }];
    case "manila-share-create":
    case "share-resize":
    case "share-recycle-change":
      return [{ kind: "share", id }];
    case "share-access-change":
      return [{ kind: "share", id: message.shareId }];
    case "share-delete":
      return message.state === "failed" ? [{ kind: "share", id }] : [];
    case "volume-attachment-change":
      return [{ kind: "volume", id }, { kind: "instance", id: message.serverId }];
    case "volume-delete":
      return message.state === "succeeded" ? [] : [{ kind: "volume", id }];
    case "volume-backup-create":
    case "volume-backup-delete":
      return message.kind === "volume-backup-delete" && message.state === "succeeded" ? [] : [{ kind: "volume-backup", id }];
    case "volume-snapshot-create":
      return [{ kind: "volume", id: message.sourceId }, { kind: "volume-snapshot", id, sourceId: message.sourceId }];
    case "share-snapshot-create":
      return [{ kind: "share-snapshot", id, sourceId: message.sourceId }, { kind: "share", id: message.sourceId }];
    case "volume-snapshot-delete":
    case "share-snapshot-delete":
      return message.state === "succeeded" ? [] : [{
        kind: message.kind === "volume-snapshot-delete" ? "volume-snapshot" : "share-snapshot", id, sourceId: message.sourceId,
      }];
    default:
      return isInstanceLifecycleKind(message.kind) && message.kind !== "instance-delete"
        ? [{ kind: "instance", id }] : [];
  }
}

function deletionKey(scope: OperationScope, target: DeletionTarget) {
  if (target.kind === "dns-recordset") {
    return JSON.stringify([operationScopeKey(scope), target.kind, target.id.toLowerCase(), target.zoneId.toLowerCase(), target.zoneAccess]);
  }
  const parentId = "sourceId" in target ? target.sourceId : "loadBalancerId" in target ? target.loadBalancerId
    : "clusterId" in target ? target.clusterId : undefined;
  return JSON.stringify([operationScopeKey(scope), target.kind, target.id.toLowerCase(),
    ...(parentId ? [parentId.toLowerCase()] : []),
    ...("poolId" in target ? [target.poolId.toLowerCase()] : []),
    ...("listenerId" in target ? [target.listenerId.toLowerCase()] : []),
    ...("policyId" in target ? [target.policyId.toLowerCase()] : [])]);
}

export function confirmedDeletionKeys(message: OperationMessage) {
  const { scope, resourceId: id, state } = message;
  switch (message.kind) {
    case "s3-bucket-delete":
      return state === "succeeded" ? [message.key] : [];
    case "load-balancer-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "load-balancer", id })] : [];
    case "octavia-listener-delete":
    case "octavia-pool-delete":
      return state === "succeeded" ? [deletionKey(scope, {
        kind: message.kind === "octavia-listener-delete" ? "octavia-listener" : "octavia-pool",
        id, loadBalancerId: message.loadBalancerId,
      })] : [];
    case "octavia-member-delete":
    case "octavia-health-monitor-delete":
      return state === "succeeded" ? [deletionKey(scope, {
        kind: message.kind === "octavia-member-delete" ? "octavia-member" : "octavia-health-monitor",
        id, loadBalancerId: message.loadBalancerId, poolId: message.poolId,
      })] : [];
    case "octavia-l7-policy-delete":
      return state === "succeeded" ? [deletionKey(scope, {
        kind: "octavia-l7-policy", id, loadBalancerId: message.loadBalancerId, listenerId: message.listenerId,
      })] : [];
    case "octavia-l7-rule-delete":
      return state === "succeeded" ? [deletionKey(scope, {
        kind: "octavia-l7-rule", id, loadBalancerId: message.loadBalancerId, listenerId: message.listenerId, policyId: message.policyId,
      })] : [];
    case "dns-zone-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "dns-zone", id })] : [];
    case "dns-recordset-delete":
      return state === "succeeded" ? [deletionKey(scope, dnsRecordsetTarget(message))] : [];
    case "barbican-order-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "barbican-order", id })] : [];
    case "magnum-cluster-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "magnum-cluster", id })] : [];
    case "magnum-template-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "magnum-template", id })] : [];
    case "magnum-node-group-delete":
      return state === "succeeded" ? [deletionKey(scope, magnumNodeGroupTarget(message))] : [];
    case "glance-image-delete":
      return state === "succeeded" ? message.imageIds.map((id) => deletionKey(scope, { kind: "image", id })) : [];
    case "instance-delete":
      return state === "succeeded" && message.permanentlyDeleted
        ? [deletionKey(scope, { kind: "instance", id })] : [];
    case "instance-lifecycle-batch":
      return message.action === "delete"
        ? message.targets.filter(({ outcome, permanentlyDeleted }) => outcome === "succeeded" && permanentlyDeleted)
          .map(({ id }) => deletionKey(scope, { kind: "instance", id }))
        : [];
    case "volume-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "volume", id })] : [];
    case "volume-backup-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "volume-backup", id })] : [];
    case "volume-backup-delete-batch":
      return message.targets.filter(({ outcome }) => outcome === "succeeded")
        .map(({ id }) => deletionKey(scope, { kind: "volume-backup", id }));
    case "share-delete":
      return state === "succeeded" ? [deletionKey(scope, { kind: "share", id })] : [];
    case "volume-snapshot-delete":
    case "share-snapshot-delete":
      return state === "succeeded" ? [deletionKey(scope, {
        kind: message.kind === "volume-snapshot-delete" ? "volume-snapshot" : "share-snapshot",
        id, sourceId: message.sourceId,
      })] : [];
    case "volume-delete-batch":
      return message.targets.filter(({ outcome }) => outcome === "succeeded")
        .map(({ id }) => deletionKey(scope, { kind: "volume", id }));
    case "volume-snapshot-delete-batch":
      return message.targets.filter(({ outcome }) => outcome === "succeeded")
        .map(({ id, sourceId }) => deletionKey(scope, { kind: "volume-snapshot", id, sourceId }));
    default:
      return [];
  }
}

export function reconcileDeletionHistory(messages: OperationMessage[]) {
  const deleted = new Set<string>();
  for (const message of messages) {
    for (const key of confirmedDeletionKeys(message)) deleted.add(key);
    if (message.deletedResources?.length) {
      for (const target of potentialDeletionLinks(message)) {
        if (message.deletedResources.includes(target.kind)) deleted.add(deletionKey(message.scope, target));
      }
    }
  }
  if (!deleted.size) return messages;
  // Keep the marker on affected entries even if the deletion itself leaves history.
  return messages.map((message): OperationMessage => {
    const newMarkers = potentialDeletionLinks(message)
      .filter((target) => !message.deletedResources?.includes(target.kind) && deleted.has(deletionKey(message.scope, target)))
      .map(({ kind }) => kind);
    return newMarkers.length ? { ...message, deletedResources: [...(message.deletedResources ?? []), ...newMarkers] } : message;
  });
}

export function addOperationMessage(
  messages: OperationMessage[],
  message: OperationMessage,
  { bucketLinksBeforeDelete, verifiedBucketRemovalKey }: OperationRegistrationOptions = {},
) {
  if (messages.some(({ key }) => key === message.key)) return messages;
  if (message.kind === "s3-bucket-delete" && (message.state === "succeeded" || message.state === "unverified")) {
    const sameBucket = (entry: OperationMessage) =>
      entry.resourceId === message.resourceId && operationScopeKey(entry.scope) === operationScopeKey(message.scope);
    const verifiedReceipt = message.state === "succeeded" && verifiedBucketRemovalKey
      ? messages.find((entry) => entry.key === verifiedBucketRemovalKey &&
          entry.kind === "s3-bucket-delete" && entry.state === "unverified" && sameBucket(entry))
      : undefined;
    // Bucket names can be reused. Retire only links captured before this write.
    const history = messages.filter((entry) => entry !== verifiedReceipt).map((entry): OperationMessage => {
      if ((entry.kind !== "s3-bucket-create" && entry.kind !== "s3-upload") ||
          entry.bucketDeletedBy || entry.state !== "succeeded" || !sameBucket(entry)) return entry;
      if (verifiedReceipt
        ? entry.bucketRemovalUnconfirmedBy !== verifiedReceipt.key
        : entry.bucketRemovalUnconfirmedBy || !bucketLinksBeforeDelete?.has(entry.key)) return entry;
      return message.state === "succeeded"
        ? { ...entry, bucketDeletedBy: message.key, bucketRemovalUnconfirmedBy: undefined }
        : { ...entry, bucketRemovalUnconfirmedBy: message.key };
    });
    return limitCompletedMessages([message, ...history]);
  }
  if ((message.kind === "dns-recordset-delete" || message.kind === "barbican-order-delete") && message.state === "succeeded") {
    const [removed] = confirmedDeletionKeys(message);
    const pendingKind = message.kind === "dns-recordset-delete" ? "dns-recordset-change" : "barbican-order-create";
    const history = messages.map((entry): OperationMessage =>
      entry.kind === pendingKind && entry.state === "pending" &&
        potentialDeletionLinks(entry).some((target) => deletionKey(entry.scope, target) === removed)
        ? { ...entry, state: "unverified", completedAt: message.acceptedAt, unread: false }
        : entry);
    return limitCompletedMessages(reconcileDeletionHistory([message, ...history]));
  }
  const canReplace = isResize(message) || message.kind === "share-access-change" ||
    message.kind === "magnum-cluster-delete" || message.kind === "magnum-cluster-upgrade" || isMagnumNodeGroupChangeKind(message.kind) ||
    message.kind === "share-recycle-change" || message.kind === "dns-recordset-change";
  const history = canReplace
    ? messages.map((entry): OperationMessage =>
        entry.state === "pending" && operationKey(entry) === operationKey(message) &&
          (message.kind !== "dns-recordset-change" || (entry.kind === message.kind &&
            entry.zoneId === message.zoneId && entry.zoneAccess === message.zoneAccess && entry.version < message.version))
          ? { ...entry, state: "unverified", completedAt: message.acceptedAt, unread: false }
          : entry)
    : messages;
  return limitCompletedMessages(reconcileDeletionHistory([message, ...history]));
}

export function stopBucketRemovalCheck(
  messages: OperationMessage[],
  scopeKey: string | null,
  key: string,
) {
  const index = messages.findIndex((entry) =>
    entry.kind === "s3-bucket-delete" &&
    entry.state === "unverified" &&
    entry.key === key &&
    operationScopeKey(entry.scope) === scopeKey &&
    !entry.bucketRemovalCheckStopped,
  );
  if (index < 0) return messages;
  return messages.with(index, { ...messages[index], bucketRemovalCheckStopped: true });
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
  outcome: OperationSettlement,
  completedAt = Date.now(),
) {
  const target = messages.find((message) => message.key === key);
  if (!target || target.state !== "pending") return messages;
  const state = typeof outcome === "string" ? outcome : outcome.state;
  const removedMagnumResource = state === "succeeded" &&
    (target.kind === "magnum-cluster-delete" || target.kind === "magnum-node-group-delete")
    ? confirmedDeletionKeys({ ...target, state })[0] : undefined;
  const previous = messages.filter((message) => message.key !== key);
  return limitCompletedMessages(reconcileDeletionHistory([
    {
      ...target, state, completedAt, unread: true,
      ...(typeof outcome !== "string" && (outcome.state === "failed" ? { failure: outcome }
        : target.kind === "instance-delete" ? { permanentlyDeleted: outcome.permanentlyDeleted } : {})),
    },
    ...previous.map((message): OperationMessage =>
      removedMagnumResource && message.state === "pending" &&
        potentialDeletionLinks(message).some((resource) => deletionKey(message.scope, resource) === removedMagnumResource)
        ? { ...message, state: "unverified", completedAt, unread: false }
        : message),
  ]));
}

export function operationBatchState(targets: BatchOperationMessage["targets"]) {
  if (targets.some(({ outcome }) => !outcome)) return "pending";
  if (targets.some(({ outcome }) => outcome === "failed")) return "failed";
  if (targets.some(({ outcome }) => outcome === "unverified")) return "unverified";
  return "succeeded";
}

export function reconcileOperationBatch<T extends BatchOperationMessage>(
  message: T,
  observations: readonly BatchOperationObservation[],
  recordedAt: number,
  stopWaiting = false,
): T {
  if (message.state !== "pending") return message;
  const updates = new Map(observations.map((observation) => [observation.id, observation]));
  let changed = false;
  const targets = message.targets.map((target) => {
    if (target.outcome) return target;
    const observation = updates.get(target.id);
    const outcome = observation && observation.requestId === target.requestId ? observation.outcome
      : stopWaiting ? "unverified" : undefined;
    if (!outcome) return target;
    changed = true;
    const permanentlyDeleted = message.kind === "instance-lifecycle-batch" && message.action === "delete" &&
      outcome === "succeeded" && observation?.permanentlyDeleted;
    return { ...target, outcome, ...(permanentlyDeleted && { permanentlyDeleted }) };
  });
  if (!changed) return message;
  const state = operationBatchState(targets);
  if (state === "pending") return { ...message, targets };
  return { ...message, targets, state, completedAt: recordedAt, unread: true };
}

export function updateOperationBatch(
  messages: OperationMessage[],
  key: string,
  observations: readonly BatchOperationObservation[],
  recordedAt: number,
  stopWaiting = false,
) {
  const message = messages.find((entry) => entry.key === key);
  if (!message || !isBatchOperation(message)) return messages;
  const updated = reconcileOperationBatch(message, observations, recordedAt, stopWaiting);
  if (updated === message) return messages;
  const next = updated.state === "pending"
    ? messages.map((entry) => entry === message ? updated : entry)
    : [updated, ...messages.filter((entry) => entry !== message)];
  return limitCompletedMessages(reconcileDeletionHistory(next));
}

export function dismissOperationMessages(
  messages: OperationMessage[],
  scopeKey: string | null,
  key?: string,
) {
  if (!scopeKey) return messages;
  return messages.map((message): OperationMessage =>
    message.state !== "pending" && !message.dismissed &&
    (key === undefined || message.key === key) && operationScopeKey(message.scope) === scopeKey
      ? { ...message, unread: false, dismissed: true }
      : message,
  );
}

export function unannouncedOperationMessages(
  messages: readonly OperationMessage[],
  announced: ReadonlySet<string>,
) {
  return messages.filter((message): message is OperationMessage & { state: OperationOutcome } =>
    message.state !== "pending" && message.unread && !message.dismissed && !announced.has(message.key),
  );
}

function octaviaProvisioningTitle(resource: string, state: OperationMessage["state"]) {
  return state === "succeeded" ? `${resource} provisioned`
    : `${resource} creation ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`;
}

function octaviaDeletionTitle(resource: string, state: OperationMessage["state"], removal = false) {
  if (state === "succeeded") return `${resource} ${removal ? "removed" : "deleted"}`;
  const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
  return `${resource} ${removal ? "removal" : "deletion"} ${suffix}`;
}

type OperationMessageDetails = {
  title: string;
  serviceName: NotificationServiceName;
  href: string;
  actionLabel: string;
  diagnostic?: { href: string; actionLabel: string };
  reason?: string;
  deletedResource?: { key: string; label: string };
};

export function operationMessageDetails(message: OperationMessage): OperationMessageDetails {
  const diagnostic = cinderFailureDiagnostic(message);
  const details = {
    ...describeOperationMessage(message),
    ...(diagnostic ? { diagnostic } : {}),
  };
  if ((message.kind === "s3-bucket-create" || message.kind === "s3-upload") && message.bucketDeletedBy) {
    return {
      ...details, href: "/object-storage/buckets", actionLabel: "View buckets",
      deletedResource: { key: message.bucketDeletedBy, label: "Bucket removed" },
    };
  }
  if ((message.kind === "s3-bucket-create" || message.kind === "s3-upload") && message.bucketRemovalUnconfirmedBy) {
    return {
      ...details, href: "/object-storage/buckets", actionLabel: "View buckets",
      deletedResource: { key: message.bucketRemovalUnconfirmedBy, label: "Bucket deletion unconfirmed" },
    };
  }
  if (!message.deletedResources?.length) return details;
  // Match the link itself: some receipts can link to an independently surviving resource.
  const target = potentialDeletionLinks(message).find((target) => {
    if (!message.deletedResources?.includes(target.kind)) return false;
    if (target.kind === "volume-backup") return true;
    if (target.kind === "dns-recordset") {
      return details.href === zoneRecordsetsHref(target.zoneId, target.id, target.zoneAccess);
    }
    if (target.kind === "magnum-node-group") {
      return details.href === magnumNodeGroupHref(target);
    }
    if ("loadBalancerId" in target) {
      const { detailHref } = octaviaChildLink(target);
      // Rules share the listener URL with their policy but use a different fragment.
      if (target.kind === "octavia-l7-policy" && "policyId" in message) {
        const rule = octaviaRoutingLink({ ...target, kind: "octavia-l7-rule", id: message.resourceId, policyId: target.id });
        if (details.href === rule.detailHref) return true;
      }
      return details.href === detailHref || details.href.startsWith(`${detailHref}#`);
    }
    const { kind, id } = target;
    if (kind === "instance") {
      const { pathname } = new URL(details.href, "https://sunrise.invalid");
      return (["overview", "interfaces", "action-log"] as const).some(
        (tab) => pathname === instanceTabHref(id, tab),
      );
    }
    const detailHref = resourceDetailHref(deletionDestinations[kind].detailKind, id);
    if (kind === "volume")
      return new URL(details.href, "https://sunrise.invalid").pathname === detailHref;
    return details.href === detailHref ||
      (kind === "load-balancer" && details.href.startsWith(`${detailHref}/`)) ||
      (kind === "magnum-cluster" && (details.href === magnumNodeGroupsHref(id) ||
        details.href.startsWith(`${magnumNodeGroupsHref(id)}/`))) ||
      (kind === "dns-zone" && (details.href.startsWith(`${detailHref}?`) || details.href.startsWith(`${detailHref}#`))) ||
      (kind === "share" && details.href === `${detailHref}#access-rules`);
  });
  if (!target) return details;
  if (target.kind === "dns-recordset") {
    return {
      ...details,
      href: zoneRecordsetsHref(target.zoneId, undefined, target.zoneAccess),
      actionLabel: "View zone recordsets",
      deletedResource: { key: deletionKey(message.scope, target), label: "Recordset removed" },
    };
  }
  if (target.kind === "magnum-node-group") {
    return {
      ...details,
      href: magnumNodeGroupsHref(target.clusterId),
      actionLabel: "View node groups",
      deletedResource: { key: deletionKey(message.scope, target), label: "Node group removed" },
    };
  }
  if ("loadBalancerId" in target) {
    const { href, actionLabel, label } = octaviaChildLink(target);
    return {
      ...details, href, actionLabel, deletedResource: { key: deletionKey(message.scope, target), label },
    };
  }
  const { href, actionLabel, label } = deletionDestinations[target.kind];
  return { ...details, href, actionLabel, deletedResource: { key: deletionKey(message.scope, target), label } };
}

function describeOperationMessage(message: OperationMessage): OperationMessageDetails {
  const { kind, resourceId, scope, state } = message;
  if (kind === "s3-bucket-delete") {
    return {
      title: state === "succeeded" ? "Bucket deleted" : "Bucket deletion unconfirmed",
      serviceName: notificationServiceNames["object-storage"],
      href: "/object-storage/buckets",
      actionLabel: "View buckets",
    };
  }
  if (kind === "glance-image-delete") {
    const count = message.imageIds.length;
    return {
      title: count === 1 ? "Image deleted" : `${count} images deleted`,
      serviceName: notificationServiceNames.image,
      href: deletionDestinations.image.href,
      actionLabel: deletionDestinations.image.actionLabel,
    };
  }
  if (kind === "load-balancer-delete") {
    const failed = state === "failed";
    const suffix = state === "pending" ? "requested" : failed ? "failed" : "not verified";
    const { href, actionLabel, detailKind } = deletionDestinations["load-balancer"];
    return {
      title: state === "succeeded" ? "Load balancer deleted" : `Load balancer deletion ${suffix}`,
      serviceName: notificationServiceNames["load-balancer"],
      href: failed ? resourceDetailHref(detailKind, resourceId) : href,
      actionLabel: failed ? "View load balancer" : actionLabel,
    };
  }
  if (kind === "dns-zone-delete") {
    const failed = state === "failed";
    const suffix = state === "pending" ? "requested" : failed ? "failed" : "not verified";
    const { href, actionLabel, detailKind } = deletionDestinations["dns-zone"];
    return {
      title: state === "succeeded" ? "DNS zone deleted" : `DNS zone deletion ${suffix}`,
      serviceName: notificationServiceNames.dns,
      href: failed ? resourceDetailHref(detailKind, resourceId) : href,
      actionLabel: failed ? "View zone" : actionLabel,
    };
  }
  if (kind === "instance-lifecycle-batch") {
    const { action, targets } = message;
    const { success } = instanceLifecycleOperations[`instance-${action}`];
    const count = targets.length;
    const instanceLabel = count === 1 ? "instance" : "instances";
    const succeeded = targets.filter(({ outcome }) => outcome === "succeeded").length;
    const failed = targets.filter(({ outcome }) => outcome === "failed");
    const activityTarget = instanceBatchActivityTarget(message);
    const unresolved = targets.filter(({ outcome }) => outcome === undefined).length;
    const unverified = targets.filter(({ outcome }) => outcome === "unverified").length;
    return {
      title: state === "succeeded" ? `${count} ${instanceLabel} ${success}`
        : state === "pending" ? `${action[0].toUpperCase()}${action.slice(1)} requested for ${count} ${instanceLabel}`
        : state === "failed" ? `${failed.length} of ${count} failed to ${action}`
        : `Could not verify ${action} for ${unverified} ${unverified === 1 ? "instance" : "instances"}`,
      serviceName: notificationServiceNames.compute,
      href: activityTarget
        ? novaActivityHref(activityTarget.id, activityTarget.requestId, scope)
        : "/compute/instances",
      actionLabel: activityTarget ? "View activity" : "View instances",
      reason: state === "pending" ? `${count - unresolved} of ${count} checked`
        : state !== "succeeded" ? `${succeeded} succeeded, ${failed.length} failed, ${unverified} not verified`
        : undefined,
    };
  }
  if (kind === "instance-interface-change") {
    const attach = message.action === "attach";
    const multiple = message.ports.length > 1;
    const activity = state === "failed" || state === "unverified";
    const attachedPort = state === "succeeded" && attach && !multiple
      ? message.ports[0]?.portId
      : undefined;
    return {
      title: state === "succeeded" ? (attach ? "Interface attached" : multiple ? "Interfaces detached" : "Interface detached")
        : `Interface ${attach ? "attachment" : multiple ? "detachments" : "detachment"} ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.compute,
      href: activity
        ? novaActivityHref(resourceId, multiple ? undefined : message.ports[0]?.requestId, scope)
        : attachedPort
          ? instanceInterfaceHref(resourceId, attachedPort, scope)
          : instanceTabHref(resourceId, "interfaces", scope),
      actionLabel: activity ? "View activity" : attachedPort ? "View interface" : "View interfaces",
    };
  }
  if (kind === "share-access-change") {
    const grant = message.action === "grant";
    const change = grant ? "grant" : "revocation";
    const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
    return {
      title: state === "succeeded" ? (grant ? "Share access granted" : "Share access revoked") : `Share access ${change} ${suffix}`,
      serviceName: notificationServiceNames.share,
      href: `${resourceDetailHref("share", message.shareId)}#access-rules`,
      actionLabel: "View access rules",
    };
  }
  if (kind === "volume-attachment-change") {
    const attach = message.action === "attach";
    const activity = state === "failed" || state === "unverified";
    return {
      title: state === "succeeded" ? (attach ? "Volume attached" : "Volume detached")
        : `Volume ${attach ? "attachment" : "detachment"} ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.volume,
      href: activity
        ? novaActivityHref(message.serverId, message.requestId, scope)
        : volumeAttachmentsHref(resourceId, scope, attach && state === "succeeded" ? message.serverId : undefined),
      actionLabel: activity ? "View activity" : "View attachments",
    };
  }
  if (kind === "volume-extend") {
    return {
      title: state === "succeeded" ? "Volume extended"
        : `Volume extension ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.volume,
      href: resourceDetailHref("volume", resourceId),
      actionLabel: "View volume",
      ...(state === "succeeded" ? {
        reason: message.attachment
          ? `Cinder capacity: ${message.size} GiB. Verify the new size in the guest.`
          : `Capacity: ${message.size} GiB`,
      } : {}),
    };
  }
  if (kind === "volume-retype") {
    return {
      title: state === "succeeded" ? "Volume type changed"
        : `Volume type change ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.volume,
      href: resourceDetailHref("volume", resourceId),
      actionLabel: "View volume",
    };
  }
  if (kind === "barbican-order-delete") {
    const { href, actionLabel } = deletionDestinations["barbican-order"];
    return { title: "Key order deleted", serviceName: notificationServiceNames["key-manager"], href, actionLabel };
  }
  if (kind === "barbican-order-create") {
    const resource = message.orderType === "key" ? "Symmetric key" : "Asymmetric key pair";
    const verified = state === "succeeded" || state === "failed";
    return {
      title: state === "succeeded" ? `${resource} generated`
        : `${resource} generation ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["key-manager"],
      href: verified ? resourceDetailHref("secret-order", resourceId) : "/key-manager/orders",
      actionLabel: verified ? "View order" : "View orders",
    };
  }
  if (kind === "magnum-template-create" || kind === "magnum-template-update" || kind === "magnum-template-delete") {
    const { href, actionLabel, detailKind } = deletionDestinations["magnum-template"];
    const deleted = kind === "magnum-template-delete";
    return {
      title: deleted ? "Cluster template deleted" : kind === "magnum-template-create" ? "Cluster template created" : "Cluster template updated",
      serviceName: notificationServiceNames["container-infra"],
      href: deleted ? href : resourceDetailHref(detailKind, resourceId),
      actionLabel: deleted ? actionLabel : "View template",
    };
  }
  if (kind === "magnum-node-group-create") {
    const verified = state === "succeeded" || state === "failed";
    const nodeGroups = magnumNodeGroupsHref(message.clusterId);
    return {
      title: state === "succeeded" ? "Node group created"
        : `Node group creation ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: verified ? magnumNodeGroupHref(magnumNodeGroupTarget(message)) : nodeGroups,
      actionLabel: verified ? "View node group" : "View node groups",
    };
  }
  if (kind === "magnum-cluster-delete") {
    const failed = state === "failed";
    const { href, actionLabel } = deletionDestinations["magnum-cluster"];
    return {
      title: state === "succeeded" ? "Cluster deleted"
        : `Cluster deletion ${state === "pending" ? "requested" : failed ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: failed ? resourceDetailHref("cluster", resourceId) : href,
      actionLabel: failed ? "View cluster" : actionLabel,
    };
  }
  if (kind === "magnum-node-group-delete") {
    const failed = state === "failed";
    const unverified = state === "unverified";
    return {
      title: state === "succeeded" ? "Node group deleted"
        : `Node group deletion ${state === "pending" ? "requested" : failed ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: failed ? magnumNodeGroupHref(magnumNodeGroupTarget(message))
        : unverified ? "/kubernetes/clusters" : magnumNodeGroupsHref(message.clusterId),
      actionLabel: failed ? "View node group" : unverified ? "View clusters" : "View node groups",
    };
  }
  if (kind === "magnum-cluster-upgrade") {
    const unverified = state === "unverified";
    return {
      title: state === "succeeded" ? "Cluster upgraded"
        : `Cluster upgrade ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: unverified ? "/kubernetes/clusters" : resourceDetailHref("cluster", resourceId),
      actionLabel: unverified ? "View clusters" : "View cluster",
    };
  }
  if (kind === "magnum-node-group-resize") {
    const unverified = state === "unverified";
    return {
      title: state === "succeeded" ? "Node group resized"
        : `Node group resize ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: unverified ? "/kubernetes/clusters" : magnumNodeGroupHref(magnumNodeGroupTarget(message)),
      actionLabel: unverified ? "View clusters" : "View node group",
    };
  }
  if (kind === "magnum-node-group-bounds") {
    const unverified = state === "unverified";
    return {
      title: state === "succeeded" ? "Node group limits saved"
        : `Node group limits update ${state === "pending" ? "requested" : "not verified"}`,
      serviceName: notificationServiceNames["container-infra"],
      href: unverified ? "/kubernetes/clusters" : magnumNodeGroupHref(magnumNodeGroupTarget(message)),
      actionLabel: unverified ? "View clusters" : "View node group",
    };
  }
  if (isInstanceLifecycleKind(kind)) {
    const { action, success } = instanceLifecycleOperations[kind];
    const deletion = kind === "instance-delete";
    const activity = state === "failed" || state === "unverified";
    return {
      title: state === "succeeded" ? `Instance ${success}`
        : `Instance ${deletion ? "deletion" : action} ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.compute,
      href: deletion ? "/compute/instances"
        : activity ? novaActivityHref(resourceId, message.requestId, scope)
        : instanceTabHref(resourceId, "overview", scope),
      actionLabel: deletion ? "View instances" : activity ? "View activity" : "View instance",
    };
  }
  if (kind === "dns-zone-import" || kind === "dns-zone-export") {
    const success = state === "succeeded";
    const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
    if (kind === "dns-zone-import") {
      return {
        title: success ? "DNS zone imported" : `DNS zone import ${suffix}`,
        serviceName: notificationServiceNames.dns,
        href: "/dns/imports",
        actionLabel: "View imports",
      };
    }
    const zoneHref = resourceDetailHref("dns-zone", message.zoneId);
    return {
      title: success ? "DNS zone file ready" : `DNS zone export ${suffix}`,
      serviceName: notificationServiceNames.dns,
      href: success ? `${zoneHref}?${new URLSearchParams({ export: resourceId })}` : zoneHref,
      actionLabel: success ? "Open export" : "View zone",
    };
  }
  if (kind === "dns-recordset-delete") {
    return {
      title: "Recordset removed from Designate",
      serviceName: notificationServiceNames.dns,
      href: zoneRecordsetsHref(message.zoneId, undefined, message.zoneAccess),
      actionLabel: "View zone recordsets",
      reason: "DNS propagation is not verified.",
    };
  }
  if (kind === "dns-recordset-change") {
    const create = message.operation === "create";
    const change = create ? "creation" : "update";
    const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
    return {
      title: state === "succeeded" ? (create ? "DNS recordset added" : "DNS recordset updated") : `DNS recordset ${change} ${suffix}`,
      serviceName: notificationServiceNames.dns,
      href: zoneRecordsetsHref(message.zoneId, state === "unverified" ? undefined : resourceId, message.zoneAccess),
      actionLabel: state === "unverified" ? "View zone recordsets" : "View recordset",
    };
  }
  if (kind === "share-recycle-change") {
    const recycle = message.action === "recycle";
    const verified = state === "succeeded";
    const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
    return {
      title: verified ? (recycle ? "Share moved to recycle bin" : "Share restored")
        : `Share ${recycle ? "recycle" : "restore"} ${suffix}`,
      serviceName: notificationServiceNames.share,
      href: verified ? resourceDetailHref("share", resourceId)
        : recycle ? "/shared-file-systems/shares/recycle-bin" : deletionDestinations.share.href,
      actionLabel: verified ? "View share" : recycle ? "View recycle bin" : deletionDestinations.share.actionLabel,
    };
  }
  if (kind === "instance-resize" || kind === "share-resize") {
    const instance = kind === "instance-resize";
    const title = `${instance ? "Instance" : "Share"} resize`;
    const review = instance && state === "review-required";
    const activity = instance && (state === "failed" || state === "unverified");
    const href = instance
      ? instanceTabHref(resourceId, "overview", scope)
      : resourceDetailHref("share", resourceId);
    return {
      title: `${title} ${review ? "ready to review" : state === "succeeded" ? "complete"
        : state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: instance ? notificationServiceNames.compute : notificationServiceNames.share,
      href: activity ? novaActivityHref(resourceId, message.requestId, scope) : href,
      actionLabel: review ? "Review resize" : activity ? "View activity" : instance ? "View instance" : "View share",
      ...(kind === "share-resize" && state === "succeeded" ? { reason: `Capacity: ${message.size} GiB` } : {}),
    };
  }
  if (kind === "octavia-l7-policy-create" || kind === "octavia-l7-rule-create" ||
      kind === "octavia-l7-policy-delete" || kind === "octavia-l7-rule-delete") {
    const resource = "policyId" in message ? "Routing rule" : "Routing policy";
    const parent = { id: resourceId, loadBalancerId: message.loadBalancerId, listenerId: message.listenerId };
    const child = "policyId" in message
      ? octaviaRoutingLink({ ...parent, kind: "octavia-l7-rule", policyId: message.policyId })
      : octaviaRoutingLink({ ...parent, kind: "octavia-l7-policy" });
    const deleting = isOctaviaComponentDeletion(kind);
    const showChild = state === "failed" || (!deleting && state === "succeeded");
    return {
      title: deleting ? octaviaDeletionTitle(resource, state) : octaviaProvisioningTitle(resource, state),
      serviceName: notificationServiceNames["load-balancer"],
      href: showChild ? child.detailHref : child.href,
      actionLabel: showChild ? child.detailAction : child.actionLabel,
    };
  }
  if (kind === "octavia-member-create" || kind === "octavia-health-monitor-create" ||
      kind === "octavia-member-delete" || kind === "octavia-health-monitor-delete") {
    const member = kind === "octavia-member-create" || kind === "octavia-member-delete";
    const resource = member ? "Pool member" : "Health monitor";
    const deleting = isOctaviaComponentDeletion(kind);
    const child = octaviaBackendLink({
      kind: member ? "octavia-member" : "octavia-health-monitor",
      id: resourceId, loadBalancerId: message.loadBalancerId, poolId: message.poolId,
    });
    const showChild = deleting ? state === "failed" : !member || state === "succeeded" || state === "failed";
    return {
      title: !deleting ? octaviaProvisioningTitle(resource, state)
        : octaviaDeletionTitle(resource, state, member),
      serviceName: notificationServiceNames["load-balancer"],
      href: showChild ? child.detailHref : child.href,
      actionLabel: showChild ? child.detailAction : child.actionLabel,
    };
  }
  if (kind === "octavia-listener-create" || kind === "octavia-pool-create" ||
      kind === "octavia-listener-delete" || kind === "octavia-pool-delete") {
    const listener = kind === "octavia-listener-create" || kind === "octavia-listener-delete";
    const deleting = isOctaviaComponentDeletion(kind);
    const resource = listener ? "Listener" : "Pool";
    const showChild = state === "failed" || (!deleting && state === "succeeded");
    const child = octaviaChildLink({
      kind: listener ? "octavia-listener" : "octavia-pool", id: resourceId, loadBalancerId: message.loadBalancerId,
    });
    return {
      title: deleting ? octaviaDeletionTitle(resource, state) : octaviaProvisioningTitle(resource, state),
      serviceName: notificationServiceNames["load-balancer"],
      href: showChild ? child.detailHref : resourceDetailHref("load-balancer", message.loadBalancerId),
      actionLabel: showChild ? child.detailAction : "View load balancer",
    };
  }
  if (kind === "instance-snapshot-create") {
    return {
      title: state === "succeeded"
        ? "Instance snapshot ready"
        : `Instance snapshot ${state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified"}`,
      serviceName: notificationServiceNames.compute,
      href: state === "succeeded"
        ? resourceDetailHref("image", resourceId)
        : novaActivityHref(message.instanceId, message.requestId, scope),
      actionLabel: state === "succeeded" ? "View image" : "View activity",
    };
  }
  if (kind === "instance-launch-batch") {
    const batch = state === "failed" ? message.failure?.batch : undefined;
    return {
      title: state === "succeeded"
        ? `${message.instanceCount} instances ready`
        : batch
          ? `${batch.failedCount} of ${message.instanceCount} instances failed to launch`
          : state === "pending"
            ? `Launching ${message.instanceCount} instances`
            : "Instance batch launch not verified",
      serviceName: notificationServiceNames.compute,
      href: batch
        ? novaActivityHref(batch.failedInstanceId, undefined, scope)
        : "/compute/instances",
      actionLabel: batch ? "View activity" : "View instances",
    };
  }
  if (kind === "volume-delete-batch" || kind === "volume-snapshot-delete-batch" || kind === "volume-backup-delete-batch") {
    const count = message.targets.length;
    const deleted = message.targets.filter(({ outcome }) => outcome === "succeeded").length;
    const failed = message.targets.filter(({ outcome }) => outcome === "failed").length;
    const unknown = message.targets.filter(({ outcome }) => outcome === "unverified").length;
    const snapshot = kind === "volume-snapshot-delete-batch";
    const backup = kind === "volume-backup-delete-batch";
    const resource = snapshot ? "Snapshot" : backup ? "Backup" : "Volume";
    const plural = snapshot ? "snapshots" : backup ? "backups" : "volumes";
    const name = count === 1 ? resource.toLowerCase() : plural;
    const reason = state === "pending" ? `${deleted + failed + unknown} of ${count} checked`
      : state === "succeeded" ? undefined
      : [`${deleted} deleted`, failed ? `${failed} failed` : null, unknown ? `${unknown} not verified` : null].filter(Boolean).join("; ");
    return {
      title: state === "succeeded" ? `${count} ${name} deleted`
        : state === "pending" ? `Deleting ${count} ${name}`
        : state === "failed" ? `${resource} deletion incomplete` : `${resource} deletion not verified`,
      serviceName: notificationServiceNames.volume,
      href: snapshot ? "/compute/snapshots" : backup ? volumeBackupsHref() : "/compute/volumes",
      actionLabel: `View ${plural}`,
      ...(reason ? { reason } : {}),
    };
  }
  if (kind === "volume-backup-create") {
    return {
      title: state === "succeeded" ? "Volume backup ready"
        : state === "pending" ? "Volume backup requested"
        : state === "failed" ? "Volume backup failed" : "Volume backup not verified",
      serviceName: notificationServiceNames.volume,
      href: volumeBackupsHref(message.sourceId, null, message.name),
      actionLabel: "View backups",
    };
  }
  if (kind === "volume-backup-delete") {
    return {
      title: state === "succeeded" ? "Volume backup deleted"
        : state === "pending" ? "Volume backup deletion requested"
        : state === "failed" ? "Volume backup deletion failed" : "Volume backup deletion not verified",
      serviceName: notificationServiceNames.volume,
      href: state === "succeeded" ? volumeBackupsHref() : volumeBackupsHref(message.sourceId, null, message.backupName),
      actionLabel: "View backups",
    };
  }
  if (kind === "volume-backup-restore") {
    const found = state === "succeeded" || state === "failed";
    return {
      title: state === "succeeded" ? "Volume restored"
        : state === "pending" ? "Volume restore requested"
        : state === "failed" ? "Volume restore failed" : "Volume restore not verified",
      serviceName: notificationServiceNames.volume,
      href: found ? resourceDetailHref("volume", resourceId) : volumeInventoryHref(null, message.name),
      actionLabel: found ? "View volume" : "View volumes",
    };
  }
  if (kind === "volume-delete" || kind === "share-delete") {
    const volume = kind === "volume-delete";
    const failed = state === "failed";
    const suffix = state === "pending" ? "requested" : failed ? "failed" : "not verified";
    const resource = volume ? "Volume" : "Share";
    const { detailKind, href, actionLabel } = deletionDestinations[volume ? "volume" : "share"];
    return {
      title: state === "succeeded" ? (volume ? "Volume deleted" : "Share removed") : `${resource} deletion ${suffix}`,
      serviceName: notificationServiceNames[volume ? "volume" : "share"],
      href: failed ? resourceDetailHref(detailKind, resourceId) : href,
      actionLabel: failed ? `View ${resource.toLowerCase()}` : actionLabel,
    };
  }
  if (isStorageSnapshotDeletion(kind)) {
    const volume = kind === "volume-snapshot-delete";
    const resource = volume ? "Volume snapshot" : "Share snapshot";
    const suffix = state === "pending" ? "requested" : state === "failed" ? "failed" : "not verified";
    return {
      title: state === "succeeded" ? `${resource} ${volume ? "deleted" : "removed"}` : `${resource} deletion ${suffix}`,
      serviceName: volume ? notificationServiceNames.volume : notificationServiceNames.share,
      href: state === "failed"
        ? resourceDetailHref(volume ? "instance-snapshot" : "share-snapshot", resourceId)
        : volume ? "/compute/snapshots" : "/shared-file-systems/snapshots",
      actionLabel: state === "failed" ? "View snapshot" : "View snapshots",
    };
  }
  const reason = kind === "instance-launch" && state === "failed" &&
    message.failure?.reason === "nova-no-valid-host"
    ? "No suitable compute host was available."
    : undefined;
  const {
    resource,
    action,
    successTitle,
    serviceName,
    detailKind,
  } = operationKinds[kind];
  const showActivity = kind === "instance-launch" && state === "failed";
  let href = kind === "instance-launch"
    ? instanceTabHref(resourceId, showActivity ? "action-log" : "overview", scope)
    : resourceDetailHref(detailKind, resourceId);
  let actionLabel: string = operationKinds[kind].actionLabel;
  if (state === "unverified" && kind === "volume-snapshot-create") {
    href = resourceDetailHref("volume", message.sourceId);
    actionLabel = "View volume";
  } else if (state === "unverified" && kind === "share-snapshot-create") {
    href = resourceDetailHref("share", message.sourceId);
    actionLabel = "View share";
  }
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
    href,
    actionLabel: showActivity ? "View activity" : actionLabel,
    ...(reason ? { reason } : {}),
  };
}
