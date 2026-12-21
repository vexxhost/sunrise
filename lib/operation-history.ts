import { z } from "zod";
import {
  deletionResourceKinds,
  isObservedOperation,
  isBatchOperation,
  operationBatchState,
  operationKey,
  operationReadbackTiming,
  reconcileOperationBatch,
  reconcileDeletionHistory,
  type OperationMessage,
} from "@/lib/operation-messages";
import { volumeBackupDeleteBatchTargets, volumeDeleteBatchTargets, volumeSnapshotDeleteBatchTargets } from "@/lib/openstack/cinder-deletion-receipts";
import { cinderVolumeExtendTarget } from "@/lib/openstack/cinder-volume-extend-receipt";
import { cinderVolumeRetypeTarget } from "@/lib/openstack/cinder-volume-retype-receipt";
import { recordsetProvisioningTarget, recordsetZoneTarget } from "@/lib/openstack/designate-recordset-receipts";
import { designateZoneDeletionName } from "@/lib/openstack/designate-zone-input";
import { glanceDeletedImageIds } from "@/lib/openstack/glance-image-deletion";
import { magnumBoundsTarget } from "@/lib/openstack/magnum-bounds-receipt";
import { magnumResizeTarget } from "@/lib/openstack/magnum-resize-receipt";
import { magnumUpgradeTarget } from "@/lib/openstack/magnum-upgrade-receipt";
import {
  novaLaunchBatchSize,
  novaLaunchReservationId,
} from "@/lib/openstack/nova-launch-reservation";
import { novaLifecycleAction, novaLifecycleBatchTargets } from "@/lib/openstack/nova-lifecycle-receipts";

const STORAGE_KEY = "sunrise.operation-history.v1";
const COMPLETED_RETENTION_MS = 24 * 60 * 60 * 1_000;
const MAX_COMPLETED = 50;
const MAX_PENDING = 50;
const MAX_STORAGE_LENGTH = 512_000;
const MAX_CLOCK_SKEW_MS = 60_000;

const identifier = z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const uuid = z.uuid();
const requestId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const novaRequestId = z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const timestamp = z.int().nonnegative();
const interfaceAction = z.enum(["attach", "detach"]);
const message = z.object({
  key: z.string().max(1_000),
  resourceId: uuid,
  name: z.string().max(2_048),
  scope: z.object({ projectId: identifier, regionId: identifier }),
  requestId: requestId.optional(),
  acceptedAt: timestamp,
  completedAt: timestamp.optional(),
  state: z.enum(["pending", "succeeded", "failed", "unverified", "review-required"]),
  unread: z.boolean(),
  dismissed: z.boolean().optional(),
  deletedResources: z.array(z.enum(deletionResourceKinds)).max(deletionResourceKinds.length).optional(),
  volumeDeleted: z.literal(true).optional(),
  failure: z.object({
    state: z.literal("failed"),
    reason: z.literal("nova-no-valid-host").optional(),
    batch: z.object({
      failedCount: z.int().min(1).max(50),
      failedInstanceId: uuid,
    }).optional(),
  }).optional(),
});

// Persist only the display fields and the receipts consumed by read-only observers.
const storedMessage = z.discriminatedUnion("kind", [
  message.extend({
    kind: z.enum([
      "instance-launch", "volume-create", "volume-delete", "volume-backup-restore", "load-balancer-create", "load-balancer-delete", "dns-zone-create",
      "dns-zone-import", "manila-share-create", "share-delete", "glance-image-upload",
    ]),
  }),
  message.extend({ kind: z.literal("dns-zone-delete"), name: designateZoneDeletionName }),
  message.extend({
    kind: z.literal("instance-launch-batch"),
    resourceId: novaLaunchReservationId,
    instanceCount: novaLaunchBatchSize,
  }),
  message.extend({
    kind: z.literal("instance-lifecycle-batch"),
    action: novaLifecycleAction,
    targets: novaLifecycleBatchTargets,
  }),
  message.extend({ kind: z.literal("volume-delete-batch"), targets: volumeDeleteBatchTargets }),
  message.extend({ kind: z.literal("volume-backup-create"), sourceId: uuid, name: z.string().min(1).max(255), incremental: z.boolean().optional() }),
  message.extend({ kind: z.literal("volume-backup-delete"), sourceId: uuid.nullable(), backupName: z.string().max(255).nullable() }),
  message.extend({ kind: z.literal("volume-backup-delete-batch"), targets: volumeBackupDeleteBatchTargets }),
  message.extend({ kind: z.literal("volume-extend"), ...cinderVolumeExtendTarget.shape })
    .refine(({ size, previousSize, state }) => size > previousSize && state !== "review-required"),
  message.extend({ kind: z.literal("volume-retype"), ...cinderVolumeRetypeTarget.shape })
    .refine(({ previousTypeId, targetTypeId, state }) => previousTypeId !== targetTypeId && state !== "review-required"),
  message.extend({
    kind: z.literal("glance-image-delete"), imageIds: glanceDeletedImageIds, state: z.literal("succeeded"),
  }),
  message.extend({ kind: z.literal("volume-snapshot-delete-batch"), targets: volumeSnapshotDeleteBatchTargets }),
  message.extend({ kind: z.literal("instance-snapshot-create"), instanceId: uuid, bootVolumeId: uuid.nullable() }),
  message.extend({ kind: z.literal("instance-resize"), requestId: novaRequestId, flavorId: z.string().min(1).max(255) }),
  message.extend({
    kind: z.enum(novaLifecycleAction.exclude(["delete"]).options.map((action) => `instance-${action}` as const)),
    requestId: novaRequestId,
  }),
  message.extend({
    kind: z.literal("instance-delete"), requestId: novaRequestId, permanentlyDeleted: z.literal(true).optional(),
  }),
  message.extend({
    kind: z.literal("instance-rebuild"), requestId: novaRequestId, imageId: uuid, bootVolumeId: uuid.optional(),
  }),
  message.extend({ kind: z.literal("share-resize"), size: z.int().min(1).max(1_048_576), direction: z.enum(["extend", "shrink"]) }),
  message.extend({ kind: z.literal("share-recycle-change"), action: z.enum(["recycle", "restore"]) }),
  message.extend({ kind: z.literal("share-access-change"), action: z.enum(["grant", "revoke"]), shareId: uuid }),
  message.extend({ kind: z.literal("dns-zone-export"), zoneId: uuid }),
  message.extend({ kind: z.literal("dns-recordset-change"), ...recordsetProvisioningTarget.shape }),
  message.extend({ kind: z.literal("dns-recordset-delete"), ...recordsetZoneTarget.shape, state: z.literal("succeeded") }),
  message.extend({ kind: z.literal("magnum-cluster-create"), timeoutMinutes: z.int().min(1).max(1_440) }),
  message.extend({ kind: z.literal("magnum-node-group-create"), clusterId: uuid }),
  message.extend({ kind: z.literal("magnum-cluster-delete"), canVerifyFailure: z.boolean() }),
  message.extend({
    kind: z.literal("magnum-node-group-delete"), clusterId: uuid, canVerifyFailure: z.boolean(),
  }),
  message.extend({ kind: z.literal("magnum-cluster-upgrade"), ...magnumUpgradeTarget.shape })
    .refine(({ previousTemplateId, targetTemplateId }) => previousTemplateId !== targetTemplateId),
  message.extend({ kind: z.literal("magnum-node-group-resize"), ...magnumResizeTarget.shape })
    .refine(({ previousNodeCount, nodeCount }) => previousNodeCount !== nodeCount),
  message.extend({
    kind: z.literal("magnum-node-group-bounds"),
    ...magnumBoundsTarget.shape,
    state: z.enum(["pending", "succeeded", "unverified"]),
  }).refine(({ minNodeCount, maxNodeCount }) => minNodeCount <= maxNodeCount),
  message.extend({
    kind: z.enum(["magnum-template-create", "magnum-template-update", "magnum-template-delete"]),
    state: z.literal("succeeded"),
  }),
  message.extend({ kind: z.literal("barbican-order-create"), orderType: z.enum(["key", "asymmetric"]) }),
  message.extend({ kind: z.literal("barbican-order-delete"), state: z.literal("succeeded") }),
  message.extend({ kind: z.literal("volume-attachment-change"), requestId: novaRequestId, action: interfaceAction, serverId: uuid }),
  message.extend({
    kind: z.literal("instance-interface-change"), action: interfaceAction,
    ports: z.array(z.object({ portId: uuid, requestId: novaRequestId })).min(1).max(100),
  }),
  message.extend({
    kind: z.enum(["volume-snapshot-create", "share-snapshot-create", "volume-snapshot-delete", "share-snapshot-delete"]),
    sourceId: uuid,
  }),
  message.extend({
    kind: z.enum(["octavia-listener-create", "octavia-pool-create", "octavia-listener-delete", "octavia-pool-delete"]),
    loadBalancerId: uuid,
  }),
  message.extend({
    kind: z.enum(["octavia-member-create", "octavia-health-monitor-create", "octavia-member-delete", "octavia-health-monitor-delete"]),
    loadBalancerId: uuid,
    poolId: uuid,
  }),
  message.extend({
    kind: z.enum(["octavia-l7-policy-create", "octavia-l7-policy-delete"]), loadBalancerId: uuid, listenerId: uuid,
  }),
  message.extend({
    kind: z.enum(["octavia-l7-rule-create", "octavia-l7-rule-delete"]), loadBalancerId: uuid, listenerId: uuid, policyId: uuid,
  }),
  message.extend({
    kind: z.literal("s3-bucket-create"), resourceId: identifier,
    bucketDeletedBy: message.shape.key.optional(), bucketRemovalUnconfirmedBy: message.shape.key.optional(),
  }),
  message.extend({
    kind: z.literal("s3-bucket-delete"), resourceId: identifier, state: z.enum(["succeeded", "unverified"]),
    bucketRemovalCheckStopped: z.literal(true).optional(),
  }),
  message.extend({
    kind: z.literal("s3-upload"), resourceId: identifier, mode: z.enum(["direct", "proxy"]),
    bucketDeletedBy: message.shape.key.optional(),
    bucketRemovalUnconfirmedBy: message.shape.key.optional(),
    prefix: z.string().max(1_024).refine((value) => !/[\uD800-\uDFFF]/u.test(value)),
  }),
]) satisfies z.ZodType<OperationMessage>;

const MAX_STORED = MAX_PENDING + MAX_COMPLETED;
const envelope = z.object({
  sessionKey: z.string(),
  entries: z.array(z.unknown()).max(MAX_STORED),
});
const keyParts = z.union([
  z.tuple([z.string(), z.string(), z.string()]),
  z.tuple([z.string(), z.string(), z.string(), requestId.or(z.int().positive())]),
]);
function matchesOperationKey(
  key: string,
  entry: Parameters<typeof operationKey>[0],
  requireOccurrence = false,
) {
  try {
    const parsed = keyParts.safeParse(JSON.parse(key));
    return parsed.success && (!requireOccurrence || parsed.data[3] !== undefined) &&
      operationKey(entry, parsed.data[3]) === key;
  } catch {
    return false;
  }
}

function eligibleEntries(entries: readonly unknown[], now: number, restoring: boolean) {
  const seen = new Set<string>();
  const result: OperationMessage[] = [];
  let pending = 0;
  let completed = 0;
  for (const raw of entries) {
    if (pending === MAX_PENDING && completed === MAX_COMPLETED) break;
    const parsed = storedMessage.safeParse(raw);
    if (!parsed.success) continue;
    const { volumeDeleted, ...stored } = parsed.data;
    let entry: OperationMessage = volumeDeleted
      ? { ...stored, deletedResources: [...new Set(["volume" as const, ...(stored.deletedResources ?? [])])] }
      : stored;
    if (seen.has(entry.key) || !matchesOperationKey(entry.key, entry, entry.kind === "s3-bucket-delete") ||
        entry.acceptedAt > now + MAX_CLOCK_SKEW_MS)
      continue;
    if (entry.bucketDeletedBy && !matchesOperationKey(entry.bucketDeletedBy, { ...entry, kind: "s3-bucket-delete" }, true)) {
      delete entry.bucketDeletedBy;
    }
    if (entry.bucketRemovalUnconfirmedBy && !matchesOperationKey(entry.bucketRemovalUnconfirmedBy, { ...entry, kind: "s3-bucket-delete" }, true)) {
      delete entry.bucketRemovalUnconfirmedBy;
    }
    if (isBatchOperation(entry) && operationBatchState(entry.targets) !== entry.state)
      continue;
    if (entry.permanentlyDeleted && entry.state !== "succeeded") continue;
    if (entry.kind === "glance-image-delete" && entry.resourceId !== entry.imageIds[0]) continue;
    if (entry.kind === "instance-lifecycle-batch") {
      const { action, targets } = entry;
      if (targets.some(({ outcome, permanentlyDeleted }) =>
        permanentlyDeleted && (action !== "delete" || outcome !== "succeeded"))) continue;
    }

    if (entry.state === "pending") {
      if (!isObservedOperation(entry) || entry.dismissed || entry.unread || entry.completedAt !== undefined || entry.failure)
        continue;
      const deadline = entry.acceptedAt + operationReadbackTiming(entry).deadline;
      if (deadline < now - COMPLETED_RETENTION_MS) continue;
      if (restoring && deadline <= now) {
        if (isBatchOperation(entry)) {
          entry = { ...reconcileOperationBatch(entry, [], now, true), unread: false };
        } else {
          entry.state = "unverified";
          entry.completedAt = now;
        }
      }
    } else if (
      entry.completedAt === undefined || entry.completedAt < entry.acceptedAt ||
      entry.completedAt > now + MAX_CLOCK_SKEW_MS || entry.completedAt < now - COMPLETED_RETENTION_MS ||
      (entry.failure && entry.state !== "failed")
    ) {
      continue;
    }

    if (entry.state === "pending" ? pending >= MAX_PENDING : completed >= MAX_COMPLETED) continue;
    if (entry.state === "pending") pending++; else completed++;
    seen.add(entry.key);
    result.push(entry);
  }
  return result;
}

function restore(raw: string | null, sessionKey: string, now: number) {
  if (!raw || raw.length > MAX_STORAGE_LENGTH) return [];
  const parsed = envelope.safeParse(JSON.parse(raw));
  if (!parsed.success || parsed.data.sessionKey !== sessionKey) return [];
  return reconcileDeletionHistory(eligibleEntries(parsed.data.entries, now, true));
}

type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type HistoryListener = () => void;
const EMPTY_HISTORY: OperationMessage[] = [];
export const getEmptyOperationHistory = () => EMPTY_HISTORY;

export function createOperationHistoryStore(
  sessionKey: string | undefined,
  storage: () => HistoryStorage = () => window.sessionStorage,
  now: () => number = Date.now,
) {
  const listeners = new Set<HistoryListener>();
  const restoredOutcomes = new Set<string>();
  let history: OperationMessage[] | undefined;
  let connected = false;
  let discarded = false;

  const getSnapshot = () => {
    if (history) return history;
    try {
      history = sessionKey ? restore(storage().getItem(STORAGE_KEY), sessionKey, now()) : EMPTY_HISTORY;
    } catch {
      history = EMPTY_HISTORY;
    }
    for (const entry of history) {
      if (entry.state !== "pending") restoredOutcomes.add(entry.key);
    }
    return history;
  };

  const save = (current: OperationMessage[]) => {
    try {
      const entries = sessionKey ? eligibleEntries(current, now(), false) : [];
      if (entries.length > 0) {
        let value = JSON.stringify({ sessionKey, entries });
        while (value.length > MAX_STORAGE_LENGTH) {
          entries.pop();
          value = JSON.stringify({ sessionKey, entries });
        }
        storage().setItem(STORAGE_KEY, value);
      } else {
        storage().removeItem(STORAGE_KEY);
      }
    } catch {
      // Storage policy/quota failures must not stop in-memory tracking.
    }
  };

  return {
    getSnapshot,
    isRestoredOutcome: (key: string) => restoredOutcomes.has(key),
    subscribe(listener: HistoryListener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    connect() {
      connected = true;
      if (!discarded) save(getSnapshot());
      return () => { connected = false; };
    },
    discard() {
      discarded = true;
      history = EMPTY_HISTORY;
      restoredOutcomes.clear();
      save(history);
      for (const listener of listeners) listener();
    },
    update(update: (current: OperationMessage[]) => OperationMessage[]) {
      if (discarded) return;
      const current = getSnapshot();
      const next = update(current);
      if (next === current) return;
      history = next;
      if (connected) save(next);
      for (const listener of listeners) listener();
    },
  };
}
