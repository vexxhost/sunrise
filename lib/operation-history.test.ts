import { describe, expect, it, vi } from "vitest";
import { notificationEntryHref, notificationHistoryRows } from "./notification-history";
import { createOperationHistoryStore, getEmptyOperationHistory } from "./operation-history";
import {
  addOperationMessage,
  createOperationMessage,
  dismissOperationMessages,
  messagesForScope,
  operationKey,
  operationReadbackTiming,
  operationScopeKey,
  settleOperationMessage,
  stopBucketRemovalCheck,
  updateOperationBatch,
  type OperationMessage,
  type OperationScope,
} from "./operation-messages";

const storageKey = "sunrise.operation-history.v1";
const sessionKey = "signed-in-session-one";
const now = 4 * 24 * 60 * 60 * 1_000;
const scope = { projectId: "project-a", regionId: "RegionOne" };
const vmId = "6a915cdd-ad25-4097-a587-c81bb3038ff7";
const otherId = "8fdbf9b9-64b1-42aa-9fbe-a0b1c64c63b2";
const launch = (resourceId = vmId, activeScope: OperationScope = scope, acceptedAt = now - 60_000) =>
  createOperationMessage({ kind: "instance-launch", scope: activeScope, resourceId, name: "QA instance" }, acceptedAt, 1);
const volume = (occurrence = 1) => createOperationMessage({
  kind: "volume-attachment-change", action: "attach", resourceId: otherId,
  serverId: vmId, scope, name: "QA volume", requestId: `req-${vmId}`,
}, now, occurrence);

function fixture() {
  const contents = new Map<string, string>();
  const storage = {
    getItem: (key: string) => contents.get(key) ?? null,
    setItem: (key: string, value: string) => { contents.set(key, value); },
    removeItem: (key: string) => { contents.delete(key); },
  };
  return {
    storage,
    saveRaw(entries: unknown[], owner = sessionKey) {
      storage.setItem(storageKey, JSON.stringify({ sessionKey: owner, entries }));
    },
    store: (owner: string | undefined = sessionKey, time = now) =>
      createOperationHistoryStore(owner, () => storage, () => time),
  };
}

describe("tab-scoped operation history", () => {
  it("restores a pending Cinder extension with its old and requested sizes", () => {
    const { saveRaw, store } = fixture();
    const pending = createOperationMessage({
      kind: "volume-extend", scope, resourceId: otherId, name: "QA volume", requestId: "req-volume-extend",
      previousSize: 1, size: 2,
    }, now - 60_000, 1);
    saveRaw([
      pending,
      { ...pending, key: operationKey(pending, 2), size: 1 },
      { ...pending, key: operationKey(pending, 3), size: 0 },
    ]);
    expect(store().getSnapshot()).toEqual([pending]);
  });
  it("restores an attached Cinder extension without losing the exact attachment", () => {
    const { saveRaw, store } = fixture();
    const pending = createOperationMessage({
      kind: "volume-extend", scope, resourceId: otherId, name: "QA volume",
      previousSize: 1, size: 2, attachment: { serverId: vmId, attachmentId: otherId },
    }, now - 60_000, 1);
    saveRaw([
      pending,
      { ...pending, key: operationKey(pending, 2), attachment: { serverId: vmId, attachmentId: "invalid" } },
    ]);
    expect(store().getSnapshot()).toEqual([pending]);
    saveRaw(settleOperationMessage([pending], pending.key, "succeeded", now));
    expect(notificationHistoryRows(store().getSnapshot())[0].details).toMatchObject({
      reason: "Cinder capacity: 2 GiB. Verify the new size in the guest.",
    });
  });
  it("restores an exact Cinder volume retype and expires it without a false success", () => {
    const { saveRaw, store } = fixture();
    const pending = createOperationMessage({
      kind: "volume-retype", scope, resourceId: otherId, name: "QA volume", requestId: "req-volume-retype",
      previousTypeId: vmId, targetTypeId: otherId,
    }, now - 60_000, 1);
    saveRaw([
      pending,
      { ...pending, key: operationKey(pending, 2), targetTypeId: vmId },
      { ...pending, key: operationKey(pending, 3), targetTypeId: "by-name" },
    ]);
    expect(store().getSnapshot()).toEqual([pending]);
    expect(store(sessionKey, now + 60_000).getSnapshot()[0]).toMatchObject({ state: "unverified" });
  });
  it("restores completed Magnum template receipts and does not restore fabricated pending entries", () => {
    const { saveRaw, store } = fixture();
    const target = { scope, name: "QA template", resourceId: otherId, requestId: "req-magnum-template" };
    const created = createOperationMessage({ ...target, kind: "magnum-template-create" }, now - 2_000, 1);
    const updated = createOperationMessage({ ...target, kind: "magnum-template-update" }, now - 1_000, 2);
    const deleted = createOperationMessage({ ...target, kind: "magnum-template-delete" }, now, 3);
    saveRaw([
      deleted, { ...updated, labels: { ignored: "example" } }, created,
      { ...updated, key: operationKey(updated, 4), state: "pending", completedAt: undefined, unread: false },
    ]);
    const history = store().getSnapshot();
    expect(history).toHaveLength(3);
    expect(history[0]).toMatchObject({ key: deleted.key, completedAt: now, requestId: target.requestId });
    expect(history[1]).toMatchObject({ key: updated.key, deletedResources: ["magnum-template"] });
    expect(history[1]).not.toHaveProperty("labels");
    expect(history[2]).toMatchObject({ key: created.key, deletedResources: ["magnum-template"] });
  });
  it("restores a pending cluster deletion with its original timeout and failure guard", () => {
    const { store } = fixture();
    const deletion = createOperationMessage({
      kind: "magnum-cluster-delete", scope, resourceId: otherId, name: "QA cluster",
      requestId: "req-magnum-delete", canVerifyFailure: false,
    }, now - 60_000, 1);
    const first = store();
    const disconnect = first.connect();
    first.update(() => [deletion]);
    disconnect();
    expect(store().getSnapshot()).toEqual([deletion]);
    expect(operationReadbackTiming(deletion)).toEqual({ interval: 20_000, deadline: 3_600_000 });
    expect(store(sessionKey, now + 3_600_000).getSnapshot()[0]).toMatchObject({
      state: "unverified",
    });
  });

  it("restores a pending group deletion only with the original parent in its receipt key", () => {
    const { store, saveRaw } = fixture();
    const receipt = createOperationMessage({
      kind: "magnum-node-group-delete", scope, clusterId: vmId,
      resourceId: otherId, name: "QA workers", requestId: "req-magnum-delete", canVerifyFailure: false,
    }, now - 60_000, 1);
    saveRaw([{ ...receipt, clusterId: otherId }, receipt]);
    expect(store().getSnapshot()).toEqual([receipt]);
    expect(operationReadbackTiming(receipt)).toEqual({ interval: 20_000, deadline: 3_600_000 });
  });

  it("restores distinct source and target templates for a pending cluster upgrade", () => {
    const { store, saveRaw } = fixture();
    const receipt = createOperationMessage({
      kind: "magnum-cluster-upgrade", scope, resourceId: vmId, name: "QA upgrade",
      previousTemplateId: otherId, targetTemplateId: "98c8442b-daf3-4f04-80ef-f1983cbca515",
      requestId: "req-magnum-upgrade",
    }, now - 60_000, 1);
    saveRaw([{ ...receipt, targetTemplateId: otherId }, receipt]);
    expect(store().getSnapshot()).toEqual([receipt]);
    expect(operationReadbackTiming(receipt)).toEqual({ interval: 20_000, deadline: 3_600_000 });
    expect(store(sessionKey, now + 3_600_000).getSnapshot()[0]).toMatchObject({ state: "unverified" });
  });

  it("restores a pending scale-to-zero with the exact parent and previous capacity", () => {
    const { store, saveRaw } = fixture();
    const receipt = createOperationMessage({
      kind: "magnum-node-group-resize", scope, clusterId: vmId,
      resourceId: otherId, name: "QA worker", requestId: "req-magnum-resize",
      previousNodeCount: 2, nodeCount: 0, canVerifyFailure: false,
    }, now - 60_000, 1);
    saveRaw([{ ...receipt, previousNodeCount: 0 }, { ...receipt, clusterId: otherId }, receipt]);
    expect(store().getSnapshot()).toEqual([receipt]);
    expect(operationReadbackTiming(receipt)).toEqual({ interval: 20_000, deadline: 3_600_000 });
  });

  it("restores a pending limits update only for the exact group, parent and valid range", () => {
    const { store, saveRaw } = fixture();
    const message = createOperationMessage({
      kind: "magnum-node-group-bounds", scope, clusterId: vmId,
      resourceId: otherId, name: "QA worker", requestId: "req-magnum-bounds",
      minNodeCount: 0, maxNodeCount: 5,
    }, now - 60_000, 1);
    saveRaw([{ ...message, minNodeCount: 6 }, { ...message, clusterId: otherId }, message]);
    expect(store().getSnapshot()).toEqual([message]);
    expect(operationReadbackTiming(message)).toEqual({ interval: 5_000, deadline: 120_000 });
    expect(store(sessionKey, now + 120_000).getSnapshot()[0]).toMatchObject({ state: "unverified" });
  });

  it("restores the key-order removal receipt and durable fallback without replaying the result", () => {
    const { store } = fixture();
    const target = { scope, name: "QA key", resourceId: otherId };
    const creation = createOperationMessage({ ...target, kind: "barbican-order-create", orderType: "key" }, now - 60_000, 1);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30_000);
    const removal = createOperationMessage({ ...target, kind: "barbican-order-delete", requestId: "req-barbican-delete" }, now, 2);
    const first = store();
    const disconnect = first.connect();
    first.update(() => addOperationMessage([ready], removal));
    disconnect();

    const restored = store();
    const disconnectRestored = restored.connect();
    expect(notificationHistoryRows(restored.getSnapshot())[1].details.href).toBe(notificationEntryHref(removal.key));
    expect(restored.isRestoredOutcome(removal.key)).toBe(true);
    restored.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), removal.key));
    disconnectRestored();
    expect(notificationHistoryRows(store().getSnapshot())[1].details).toMatchObject({
      href: "/key-manager/orders", actionLabel: "View orders", deletedResource: { label: "Order removed" },
    });
  });

  it.each(["recycle", "restore"] as const)("resumes a pending share %s and restores the completed result silently", (action) => {
    const { store } = fixture();
    const message = createOperationMessage({
      kind: "share-recycle-change", scope, action, resourceId: otherId, name: "QA share", requestId: "req-share",
    }, now, 1);
    const first = store();
    const disconnect = first.connect();
    first.update(() => [message]);
    disconnect();

    const resumed = store();
    const disconnectResumed = resumed.connect();
    expect(resumed.getSnapshot()[0]).toMatchObject({ key: message.key, action, state: "pending" });
    expect(resumed.isRestoredOutcome(message.key)).toBe(false);
    resumed.update((messages) => settleOperationMessage(messages, message.key, "succeeded", now + 1));
    disconnectResumed();
    const complete = store(sessionKey, now + 1);
    expect(notificationHistoryRows(complete.getSnapshot())[0].details.href).toBe(`/shared-file-systems/shares/${otherId}`);
    expect(complete.isRestoredOutcome(message.key)).toBe(true);
  });

  it("persists only scoped, occurrence-specific S3 deletion links", () => {
    const { store, saveRaw } = fixture();
    const request = { name: "qa-bucket", scope, resourceId: "qa-bucket" };
    const before = createOperationMessage({ ...request, kind: "s3-bucket-create" }, now, 1);
    const removal = createOperationMessage({ ...request, kind: "s3-bucket-delete" }, now, 2);
    const replacement = createOperationMessage({ ...request, kind: "s3-bucket-create" }, now, 3);
    const first = store();
    const disconnect = first.connect();
    first.update(() => addOperationMessage([before], removal, { bucketLinksBeforeDelete: new Set([before.key]) }));
    first.update((messages) => addOperationMessage(messages, replacement));
    disconnect();

    const restored = store();
    const disconnectRestored = restored.connect();
    const [current, deleted, old] = notificationHistoryRows(restored.getSnapshot());
    expect(restored.isRestoredOutcome(removal.key)).toBe(true);
    expect(current.details.href).toBe("/object-storage/buckets/qa-bucket");
    expect(deleted.details.actionLabel).toBe("View buckets");
    expect(old.details.deletedResource?.key).toBe(removal.key);
    restored.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), removal.key));
    disconnectRestored();
    expect(notificationHistoryRows(store().getSnapshot())[2].details.href).toBe("/object-storage/buckets");

    const wrongScope = createOperationMessage({
      ...request, kind: "s3-bucket-delete", scope: { ...scope, projectId: "another-project" },
    }, now, 4);
    saveRaw([{ ...before, bucketDeletedBy: wrongScope.key }, wrongScope]);
    expect(notificationHistoryRows(store().getSnapshot())[0].details.href).toBe("/object-storage/buckets/qa-bucket");
  });

  it("restores an unconfirmed S3 deletion and blocks the older bucket link", () => {
    const { store, saveRaw } = fixture();
    const request = { name: "qa-bucket", scope, resourceId: "qa-bucket" };
    const before = createOperationMessage({ ...request, kind: "s3-bucket-create" }, now, 1);
    const receipt = createOperationMessage({
      ...request, kind: "s3-bucket-delete", unconfirmed: true,
    }, now, 2);
    saveRaw(addOperationMessage([before], receipt, { bucketLinksBeforeDelete: new Set([before.key]) }));
    const restored = store().getSnapshot();
    expect(restored[0]).toMatchObject({ key: receipt.key, state: "unverified" });
    expect(notificationHistoryRows(restored)[1].details).toMatchObject({
      href: "/object-storage/buckets",
      deletedResource: { key: receipt.key, label: "Bucket deletion unconfirmed" },
    });
    expect(stopBucketRemovalCheck(restored, null, receipt.key)).toBe(restored);
    const stopped = stopBucketRemovalCheck(restored, operationScopeKey(scope), receipt.key);
    saveRaw(stopped);
    const [closed, historical] = store().getSnapshot();
    expect(closed).toMatchObject({ state: "unverified", bucketRemovalCheckStopped: true });
    expect(historical.bucketRemovalUnconfirmedBy).toBe(receipt.key);
    expect(notificationHistoryRows([closed, historical])[1].details.href).toBe("/object-storage/buckets");

    const wrongBucket = createOperationMessage({
      ...request, kind: "s3-bucket-delete", unconfirmed: true, resourceId: "another-bucket",
    }, now, 3);
    saveRaw([{ ...before, bucketRemovalUnconfirmedBy: wrongBucket.key }, wrongBucket]);
    expect(notificationHistoryRows(store().getSnapshot())[0].details.href).toBe("/object-storage/buckets/qa-bucket");
  });

  it("restores shared recordset removal links without replaying the receipt", () => {
    const { store } = fixture();
    const request = { name: "test.example.test.", scope, zoneId: vmId, zoneAccess: "shared", resourceId: otherId } as const;
    const creation = createOperationMessage({ ...request, kind: "dns-recordset-change", operation: "create", version: 1 }, now - 60_000, 1);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30_000);
    const removal = createOperationMessage({ ...request, kind: "dns-recordset-delete" }, now, 2);
    const first = store();
    const disconnect = first.connect();
    first.update(() => addOperationMessage([ready], removal));
    disconnect();

    const restored = store();
    const disconnectRestored = restored.connect();
    expect(restored.isRestoredOutcome(removal.key)).toBe(true);
    expect(notificationHistoryRows(restored.getSnapshot())[1].details.actionLabel).toBe("View deletion");
    restored.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), removal.key));
    disconnectRestored();
    expect(notificationHistoryRows(store().getSnapshot())[1].details).toMatchObject({
      href: `/dns/shared-zones/${vmId}#zone-recordsets`,
      actionLabel: "View zone recordsets",
      deletedResource: { label: "Recordset removed" },
    });
  });

  it.each(["l7-policy", "l7-rule"] as const)("restores a pending %s deletion and persists its marker", (resource) => {
    const { store } = fixture();
    const listenerId = "8d0293f8-e70e-41c5-8742-1061c15f01dd";
    const policyId = "65c130a0-3624-440e-ad93-b6ef2a2dae3c";
    const target = { scope, name: "Routing", resourceId: otherId, loadBalancerId: vmId, listenerId };
    const creation = createOperationMessage(resource === "l7-rule"
      ? { ...target, kind: "octavia-l7-rule-create", policyId }
      : { ...target, kind: "octavia-l7-policy-create" }, now - 60_000, 1);
    const receipt = { ...target, requestId: "req-routing-delete" };
    const deletion = createOperationMessage(resource === "l7-rule"
      ? { ...receipt, kind: "octavia-l7-rule-delete", policyId }
      : { ...receipt, kind: "octavia-l7-policy-delete" }, now, 2);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30_000);
    const first = store();
    const disconnect = first.connect();
    first.update(() => [deletion, ready]);
    disconnect();

    const resumed = store();
    const disconnectResumed = resumed.connect();
    expect(resumed.getSnapshot()[0]).toMatchObject({ ...deletion, state: "pending" });
    resumed.update((messages) => settleOperationMessage(messages, deletion.key, "succeeded", now + 1));
    resumed.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), deletion.key));
    disconnectResumed();
    const rows = notificationHistoryRows(store(sessionKey, now + 1).getSnapshot());
    expect(rows[0].message).toMatchObject({ key: deletion.key, dismissed: true });
    expect(rows[1].message.deletedResources).toEqual([`octavia-${resource}`]);
    const section = resource === "l7-rule" ? `#l7-policy-${policyId}` : "#l7-policies";
    expect(rows[1].details.href).toBe(`/networking/load-balancers/${vmId}/listeners/${listenerId}${section}`);
  });

  it.each(["member", "health-monitor"] as const)("restores the %s deletion scope and its exact child marker", (resource) => {
    const { store } = fixture();
    const poolId = "8d0293f8-e70e-41c5-8742-1061c15f01dd";
    const request = { scope, name: "QA child", resourceId: otherId, loadBalancerId: vmId, poolId };
    const creation = createOperationMessage({ ...request, kind: `octavia-${resource}-create` }, now - 60_000, 1);
    const deletion = createOperationMessage({ ...request, kind: `octavia-${resource}-delete` }, now, 2);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30_000);
    const first = store();
    const disconnect = first.connect();
    first.update(() => [deletion, ready]);
    disconnect();

    const resumed = store();
    const disconnectResumed = resumed.connect();
    expect(resumed.getSnapshot()[0]).toMatchObject({ key: deletion.key, state: "pending", poolId });
    resumed.update((messages) => settleOperationMessage(messages, deletion.key, "succeeded", now + 1));
    resumed.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), deletion.key));
    disconnectResumed();
    const rows = notificationHistoryRows(store(sessionKey, now + 1).getSnapshot());
    expect(rows[0].message).toMatchObject({ key: deletion.key, dismissed: true });
    expect(rows[1].message.deletedResources).toEqual([`octavia-${resource}`]);
    expect(rows[1].details.href).toBe(`/networking/load-balancers/${vmId}/pools/${poolId}${resource === "member" ? "#members" : ""}`);
  });

  it.each(["listener", "pool"] as const)("restores a pending %s deletion and persists its stale-link marker", (resource) => {
    const { store } = fixture();
    const request = { scope, name: "QA child", resourceId: otherId, loadBalancerId: vmId };
    const creation = createOperationMessage({ ...request, kind: `octavia-${resource}-create` }, now - 60_000, 1);
    const deletion = createOperationMessage({ ...request, kind: `octavia-${resource}-delete` }, now, 2);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30_000);
    const first = store();
    const disconnect = first.connect();
    first.update(() => [deletion, ready]);
    disconnect();

    const resumed = store();
    const disconnectResumed = resumed.connect();
    expect(resumed.getSnapshot()[0]).toMatchObject({ key: deletion.key, state: "pending" });
    resumed.update((messages) => settleOperationMessage(messages, deletion.key, "succeeded", now + 1));
    resumed.update((messages) => dismissOperationMessages(messages, operationScopeKey(scope), deletion.key));
    disconnectResumed();
    const rows = notificationHistoryRows(store(sessionKey, now + 1).getSnapshot());
    expect(rows[0].message).toMatchObject({ key: deletion.key, dismissed: true });
    expect(rows[1].message.deletedResources).toEqual([`octavia-${resource}`]);
    expect(rows[1].details.href).toBe(`/networking/load-balancers/${vmId}`);
  });

  it("restores unread and dismissed outcomes silently and resumes pending receipts", () => {
    const { store, storage } = fixture();
    const first = store();
    const disconnect = first.connect();
    const pending = volume();
    const [ready] = settleOperationMessage([launch()], launch().key, "succeeded", now);
    const [failed] = settleOperationMessage([launch(otherId)], launch(otherId).key, "failed", now);
    const [dismissed] = dismissOperationMessages([failed], operationScopeKey(scope), failed.key);
    first.update(() => [pending, ready, dismissed]);
    expect(storage.getItem(storageKey)).not.toBeNull();
    disconnect();

    const reloaded = store();
    reloaded.connect();
    expect(reloaded.getSnapshot()).toEqual([pending, ready, dismissed]);
    expect(reloaded.getSnapshot()).toBe(reloaded.getSnapshot());
    expect(reloaded.isRestoredOutcome(ready.key)).toBe(true);
    expect(reloaded.isRestoredOutcome(dismissed.key)).toBe(true);
    expect(reloaded.isRestoredOutcome(pending.key)).toBe(false);
    reloaded.update((current) => settleOperationMessage(current, pending.key, "succeeded", now + 1));
    expect(reloaded.getSnapshot()[0]).toMatchObject({ state: "succeeded", unread: true });
    expect(reloaded.isRestoredOutcome(pending.key)).toBe(false);
    const later = store(sessionKey, now + 1);
    expect(later.getSnapshot()[0]).toMatchObject({ state: "succeeded", key: pending.key });
    expect(later.isRestoredOutcome(pending.key)).toBe(true);
  });

  it("partitions restored entries by project, region and authenticated sign-in", () => {
    const { store, saveRaw, storage } = fixture();
    const one = launch();
    const two = launch(vmId, { ...scope, projectId: "project-b" });
    const three = launch(vmId, { ...scope, regionId: "RegionTwo" });
    saveRaw([one, two, three]);
    const current = store();
    const disconnect = current.connect();
    const history = current.getSnapshot();
    expect(messagesForScope(history, scope)).toEqual([one]);
    expect(messagesForScope(history, two.scope)).toEqual([two]);
    expect(messagesForScope(history, three.scope)).toEqual([three]);
    expect(messagesForScope(history, null)).toEqual([]);
    disconnect();

    const otherAccount = store("signed-in-session-two");
    otherAccount.connect();
    expect(otherAccount.getSnapshot()).toEqual([]);
    current.update((latest) => settleOperationMessage(latest, one.key, "succeeded", now));
    expect(storage.getItem(storageKey)).toBeNull();
    expect(store().getSnapshot()).toEqual([]);
  });

  it("clears the tab's saved entries on sign-out and ignores late responses", () => {
    const { store, storage, saveRaw } = fixture();
    const pending = launch();
    saveRaw([pending]);
    const current = store();
    current.connect();
    const listener = vi.fn();
    current.subscribe(listener);
    current.discard();
    current.update((latest) => settleOperationMessage(latest, pending.key, "succeeded", now));
    expect(current.getSnapshot()).toEqual([]);
    expect(storage.getItem(storageKey)).toBeNull();
    expect(listener).toHaveBeenCalledOnce();
  });

  it("omits stale completed entries and retires a timed-out receipt without resuming or announcing it", () => {
    const { store, saveRaw } = fixture();
    const deadline = operationReadbackTiming(launch()).deadline;
    const timedOut = launch(vmId, scope, now - deadline - 1);
    const fresh = launch(otherId, scope, now - deadline + 1);
    const ordinal = 24 * 60 * 60 * 1_000;
    const expired = createOperationMessage({
      kind: "s3-bucket-create", name: "old-bucket", resourceId: "old-bucket", scope,
    }, now - ordinal - 1, 1);
    saveRaw([timedOut, fresh, expired]);
    const history = store();
    expect(history.getSnapshot()).toEqual([
      { ...timedOut, state: "unverified", completedAt: now, unread: false }, fresh,
    ]);
    expect(history.isRestoredOutcome(timedOut.key)).toBe(true);
    expect(history.isRestoredOutcome(fresh.key)).toBe(false);
  });

  it("resumes only unresolved bulk receipts and never drops a verified failure on reload", () => {
    const { store, saveRaw } = fixture();
    const targets = [vmId, otherId].map((id) => ({ id, requestId: `req-${id}` }));
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action: "stop", targets,
      resourceId: vmId, name: "Bulk stop", scope,
    }, now, 1);
    const partial = updateOperationBatch([batch], batch.key, [{ ...targets[0], outcome: "failed" }], now + 1);
    saveRaw(partial);
    const fresh = store();
    expect(fresh.getSnapshot()).toEqual(partial);
    expect(fresh.isRestoredOutcome(batch.key)).toBe(false);

    const expired = store(sessionKey, now + operationReadbackTiming(batch).deadline);
    expect(expired.getSnapshot()[0]).toMatchObject({
      state: "failed", unread: false,
      targets: [{ ...targets[0], outcome: "failed" }, { ...targets[1], outcome: "unverified" }],
    });
    expect(expired.isRestoredOutcome(batch.key)).toBe(true);
  });

  it.each(["pause", "unpause", "suspend", "resume", "lock", "unlock", "delete"] as const)(
    "restores single and bulk %s receipts from the same tab",
    (action) => {
      const { store, saveRaw } = fixture();
      const single = createOperationMessage({
        kind: `instance-${action}`, resourceId: vmId,
        scope, name: "test VM", requestId: `req-${vmId}`,
      }, now, 1);
      const batch = createOperationMessage({
        kind: "instance-lifecycle-batch", action,
        targets: [vmId, otherId].map((id) => ({ id, requestId: `req-${id}` })),
        resourceId: otherId, name: `Bulk ${action}`, scope,
      }, now, 2);
      saveRaw([single, batch]);
      expect(store().getSnapshot()).toEqual([single, batch]);
    },
  );

  it("restores share access receipts without storing client identities or keys", () => {
    const { store, storage } = fixture();
    const first = store();
    first.connect();
    const entries = (["grant", "revoke"] as const).map((action, index) => createOperationMessage({
      kind: "share-access-change", action, resourceId: otherId, shareId: vmId,
      scope, name: "QA share",
    }, now, index + 1));
    first.update(() => entries.map((entry) => ({ ...entry, access_to: "private-client", access_key: "private-key" })));
    expect(storage.getItem(storageKey)).not.toContain("private-");
    expect(store().getSnapshot()).toEqual(entries);
  });

  it("restores versioned DNS receipts without retaining values or descriptions", () => {
    const { store, storage } = fixture();
    const first = store();
    first.connect();
    const record = createOperationMessage({
      kind: "dns-recordset-change", version: 2, operation: "update", zoneAccess: "owned",
      zoneId: otherId, resourceId: vmId, name: "test.example.org.", scope,
    }, now, 1);
    const withExtraFields = { ...record, records: ["private-value"], description: "private-note" };
    first.update(() => [withExtraFields]);
    expect(storage.getItem(storageKey)).not.toContain("private-");
    expect(store().getSnapshot()).toEqual([record]);
  });

  it("restores pending volume, share and snapshot deletion receipts", () => {
    const { store, saveRaw } = fixture();
    const snapshots = (["volume-snapshot-delete", "share-snapshot-delete"] as const)
      .map((kind, index) => createOperationMessage({
        kind, scope, name: "QA snapshot", resourceId: otherId, sourceId: vmId,
      }, now, index + 1));
    const volume = createOperationMessage({ kind: "volume-delete", scope, name: "QA volume", resourceId: vmId }, now, 3);
    const share = createOperationMessage({ kind: "share-delete", scope, name: "QA share", resourceId: vmId, requestId: `req-${vmId}` }, now, 4);
    const entries = [share, volume, ...snapshots];
    saveRaw(entries);
    expect(store().getSnapshot()).toEqual(entries);
    const create = createOperationMessage({ kind: "manila-share-create", scope, name: share.name, resourceId: vmId }, now - 60, 5);
    const [ready] = settleOperationMessage([create], create.key, "succeeded", now);
    const [removed] = settleOperationMessage([share], share.key, "succeeded", now);
    saveRaw([removed, ready]);
    const restored = store().getSnapshot();
    expect(restored).toEqual([removed, { ...ready, deletedResources: ["share"] }]);
    saveRaw([restored[1]]);
    expect(store().getSnapshot()).toEqual([restored[1]]);
  });

  it("restores partial bulk deletion without promoting the remaining volumes to success", () => {
    const { store, saveRaw } = fixture();
    const batch = createOperationMessage({
      kind: "volume-delete-batch", scope, name: "Bulk volume deletion", resourceId: vmId,
      targets: [{ id: vmId }, { id: otherId }],
    }, now - 60, 2);
    const partial = updateOperationBatch([batch], batch.key, [{ id: vmId, outcome: "succeeded" }], now);
    saveRaw(partial);
    expect(store().getSnapshot()).toEqual(partial);
    expect(store(sessionKey, now + 10 * 60_000).getSnapshot()).toMatchObject([{
      state: "unverified", unread: false, targets: [{ id: vmId, outcome: "succeeded" }, { id: otherId, outcome: "unverified" }],
    }]);
  });

  it("restores only complete snapshot targets and preserves each source volume", () => {
    const { store, saveRaw } = fixture();
    const batch = createOperationMessage({
      kind: "volume-snapshot-delete-batch", scope, name: "Bulk snapshot deletion", resourceId: vmId,
      targets: [{ id: vmId, sourceId: otherId }, { id: otherId, sourceId: vmId }],
    }, now - 60, 2);
    const partial = updateOperationBatch([batch], batch.key, [{ id: vmId, outcome: "succeeded" }], now);
    saveRaw(partial);
    expect(store().getSnapshot()).toEqual(partial);
    saveRaw([{ ...batch, targets: [{ id: vmId }] }]);
    expect(store().getSnapshot()).toEqual([]);
  });

  it("restores only complete Glance deletion receipts and keeps the image marker after receipt expiry", () => {
    const { store, saveRaw } = fixture();
    const upload = createOperationMessage({
      kind: "glance-image-upload", scope, resourceId: vmId, name: "QA image",
    }, now - 60, 1);
    const batch = createOperationMessage({
      kind: "glance-image-delete", scope, resourceId: vmId, name: "Bulk image deletion", imageIds: [vmId, otherId],
    }, now, 2);
    saveRaw([batch, upload]);
    const restored = store().getSnapshot();
    expect(restored).toEqual([batch, { ...upload, deletedResources: ["image"] }]);
    saveRaw([restored[1]]);
    expect(store().getSnapshot()).toEqual([restored[1]]);
    for (const receipt of [
      { ...batch, imageIds: [] },
      { ...batch, imageIds: [otherId] },
      { ...batch, imageIds: [vmId, vmId.toUpperCase()] },
      { ...batch, state: "unverified" },
    ]) {
      saveRaw([receipt, upload]);
      expect(store().getSnapshot()).toEqual([upload]);
    }
  });

  it("restores an Octavia deletion and preserves the original resource marker when that receipt ages out", () => {
    const { store, saveRaw } = fixture();
    const request = { scope, resourceId: vmId, name: "QA load balancer" };
    const create = createOperationMessage({ ...request, kind: "load-balancer-create" }, now - 60, 1);
    const deletion = createOperationMessage({ ...request, kind: "load-balancer-delete", requestId: `req-${vmId}` }, now - 20, 2);
    const [ready] = settleOperationMessage([create], create.key, "succeeded", now - 30);
    saveRaw([deletion, ready]);
    expect(store().getSnapshot()).toEqual([deletion, ready]);
    const [removed] = settleOperationMessage([deletion], deletion.key, "succeeded", now);
    saveRaw([removed, ready]);
    const restored = store().getSnapshot();
    expect(restored).toEqual([removed, { ...ready, deletedResources: ["load-balancer"] }]);
    saveRaw([restored[1]]);
    expect(store().getSnapshot()).toEqual([restored[1]]);
  });

  it("restores a pending Designate deletion and keeps the marker if the receipt leaves history", () => {
    const { store, saveRaw } = fixture();
    const request = { scope, resourceId: vmId, name: "zone.example.test." };
    const creation = createOperationMessage({ ...request, kind: "dns-zone-create" }, now - 60, 1);
    const deletion = createOperationMessage({ ...request, kind: "dns-zone-delete", requestId: `req-${vmId}` }, now - 20, 2);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", now - 30);
    saveRaw([deletion, ready, { ...deletion, name: "*.example.test." }]);
    expect(store().getSnapshot()).toEqual([deletion, ready]);
    const [removed] = settleOperationMessage([deletion], deletion.key, "succeeded", now);
    saveRaw([removed, ready]);
    const restored = store().getSnapshot();
    expect(restored).toEqual([removed, { ...ready, deletedResources: ["dns-zone"] }]);
    saveRaw([restored[1]]);
    expect(store().getSnapshot()).toEqual([restored[1]]);
  });

  it.each(["single", "batch"] as const)("restores Nova %s termination evidence and retains the stale-link marker", (kind) => {
    const { store, saveRaw } = fixture();
    const request = { scope, name: "QA instance", resourceId: vmId };
    const acceptedAt = now - 60;
    const target = { id: vmId, requestId: `req-${vmId}` };
    const receipt = kind === "single"
      ? createOperationMessage({ ...request, kind: "instance-delete", requestId: target.requestId }, acceptedAt, 2)
      : createOperationMessage({
        ...request, kind: "instance-lifecycle-batch", action: "delete",
        targets: [target, { id: otherId, requestId: `req-${otherId}` }],
      }, acceptedAt, 2);
    const [observed] = kind === "single"
      ? settleOperationMessage([receipt], receipt.key, { state: "succeeded", permanentlyDeleted: true }, now)
      : updateOperationBatch([receipt], receipt.key, [{ ...target, outcome: "succeeded", permanentlyDeleted: true }], now);
    const [ready] = settleOperationMessage([launch()], launch().key, "succeeded", now);
    saveRaw([observed, ready]);
    const restored = store().getSnapshot();
    expect(restored).toEqual([observed, { ...ready, deletedResources: ["instance"] }]);
    saveRaw([restored[1]]);
    expect(store().getSnapshot()).toEqual([restored[1]]);
  });

  it("reconciles existing stored deletions and retains the marker after the deletion entry ages out of history", () => {
    const { store, saveRaw } = fixture();
    const request = { scope, name: "QA volume", resourceId: vmId };
    const created = createOperationMessage({ ...request, kind: "volume-create" }, now - 50, 1);
    const deletion = createOperationMessage({ ...request, kind: "volume-delete" }, now - 40, 2);
    const [ready] = settleOperationMessage([created], created.key, "succeeded", now - 10);
    const [deleted] = settleOperationMessage([deletion], deletion.key, "succeeded", now - 20);
    saveRaw([ready, { ...deleted, dismissed: true }]);
    const restored = store();
    restored.connect();
    expect(restored.getSnapshot()[0]).toEqual({ ...ready, deletedResources: ["volume"] });
    const day = 24 * 60 * 60 * 1000;
    expect(store(sessionKey, now + day - 15).getSnapshot()).toEqual([{ ...ready, deletedResources: ["volume"] }]);
    expect(store("other-session", now).getSnapshot()).toEqual([]);
  });

  it("migrates existing volume markers and restores independent snapshot markers after reload", () => {
    const { store, saveRaw, storage } = fixture();
    const created = createOperationMessage({ kind: "volume-create", scope, name: "QA volume", resourceId: vmId }, now - 50, 1);
    const [ready] = settleOperationMessage([created], created.key, "succeeded", now - 10);
    const snapshot = createOperationMessage({
      kind: "volume-snapshot-create", scope, resourceId: otherId, sourceId: vmId, name: "QA snapshot",
    }, now - 40, 2);
    const [snapshotReady] = settleOperationMessage([snapshot], snapshot.key, "succeeded", now - 20);
    const snapshotEntry = { ...snapshotReady, deletedResources: ["volume", "volume-snapshot"] };
    saveRaw([{ ...ready, volumeDeleted: true }, snapshotEntry]);
    const history = store();
    history.connect();
    expect(history.getSnapshot()).toEqual([{ ...ready, deletedResources: ["volume"] }, snapshotEntry]);
    expect(storage.getItem(storageKey)).not.toContain("volumeDeleted");
    expect(store().getSnapshot()).toEqual(history.getSnapshot());
  });

  it("resumes a pending backup delete and preserves the earlier backup's removal marker", () => {
    const { store, saveRaw } = fixture();
    const target = { resourceId: otherId, scope, name: "QA backup", sourceId: vmId };
    const created = createOperationMessage({ ...target, kind: "volume-backup-create" }, now - 60, 1);
    const [ready] = settleOperationMessage([created], created.key, "succeeded", now - 50);
    const deleting = createOperationMessage({ ...target, kind: "volume-backup-delete", backupName: target.name }, now - 20, 2);
    saveRaw([deleting, ready]);
    expect(store().getSnapshot()).toEqual([deleting, ready]);
    const [removed, old] = settleOperationMessage([deleting, ready], deleting.key, "succeeded", now);
    saveRaw([removed, old]);
    expect(store().getSnapshot()).toEqual([removed, { ...ready, deletedResources: ["volume-backup"] }]);
    saveRaw([old]);
    expect(store().getSnapshot()).toEqual([{ ...ready, deletedResources: ["volume-backup"] }]);
  });

  it("drops malformed or forged entries and strips anything outside the allowed model", () => {
    const { store, saveRaw, storage } = fixture();
    const good = launch();
    const receipt = volume();
    const missingPort = { ...receipt, kind: "instance-interface-change" };
    const badScope = { ...good, scope: { ...scope, projectId: "project-b" } };
    const badKey = { ...good, key: '["wrong","instance-launch","wrong"]' };
    const future = launch(otherId, scope, now + 2 * 60_000);
    const forgedUpload = {
      ...createOperationMessage({
        kind: "s3-bucket-create", resourceId: ".", scope, name: "bad-bucket",
      }, now, 2),
    };
    const payload = {
      ...good, upstreamBody: "private backend content", accessToken: "not-a-storable-field",
      scope: { ...good.scope, password: "not-a-storable-field" },
    };
    saveRaw([
      missingPort, badScope, badKey, forgedUpload, future,
      { ...good, kind: "unsupported-kind" }, { ...good, state: "anything" },
      { ...receipt, requestId: "missing-nova-receipt" }, payload, good, receipt,
    ]);
    const restored = store();
    restored.connect();
    expect(restored.getSnapshot()).toEqual([good, receipt]);
    expect(storage.getItem(storageKey)).not.toMatch(/upstreamBody|password|accessToken|private backend content/);
  });

  it("does not collide with earlier occurrences after a refresh", () => {
    const { store, saveRaw } = fixture();
    const request = { kind: "glance-image-upload" as const, scope, resourceId: vmId, name: "QA image" };
    const first = createOperationMessage(request, now, "first-occurrence");
    const next = createOperationMessage(request, now, "next-occurrence");
    saveRaw([first]);
    const restored = store();
    restored.connect();
    restored.update((current) => addOperationMessage(current, next));
    expect(restored.getSnapshot()).toEqual([next, first]);
    expect(restored.isRestoredOutcome(next.key)).toBe(false);
  });

  it("bounds saved pending and completed records while keeping the open tab's pending history", () => {
    const { store } = fixture();
    const active = store();
    active.connect();
    const entries = Array.from({ length: 60 }, (_, index): OperationMessage[] => {
      const request = { ...launch(), resourceId: `8fdbf9b9-64b1-42aa-9fbe-${String(index).padStart(12, "0")}` };
      return [
        { ...request, key: operationKey(request) },
        createOperationMessage({
          kind: "s3-bucket-create", name: "QA bucket", scope, resourceId: "qa-bucket",
        }, now, index + 1),
      ];
    }).flat();
    active.update(() => entries);
    expect(active.getSnapshot()).toHaveLength(120);
    const restored = store().getSnapshot();
    expect(restored.filter(({ state }) => state === "pending")).toHaveLength(50);
    expect(restored.filter(({ state }) => state === "succeeded")).toHaveLength(50);
  });

  it("uses live history if storage is unavailable or malformed", () => {
    const blocked = createOperationHistoryStore(sessionKey, () => { throw new Error("storage blocked"); }, () => now);
    blocked.connect();
    expect(blocked.getSnapshot()).toBe(getEmptyOperationHistory());
    blocked.update((current) => addOperationMessage(current, launch()));
    expect(blocked.getSnapshot()).toEqual([launch()]);

    const { store, storage } = fixture();
    storage.setItem(storageKey, "invalid JSON");
    const malformed = store();
    malformed.connect();
    expect(malformed.getSnapshot()).toEqual([]);
    expect(storage.getItem(storageKey)).toBeNull();
  });
});
