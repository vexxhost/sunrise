import { describe, expect, it } from "vitest";
import {
  addOperationMessage,
  createOperationMessage,
  dismissOperationMessages,
  messagesForScope,
  operationKey,
  operationMessageDetails,
  operationReadbackTiming,
  operationScopeKey,
  settleOperationMessage,
  unannouncedOperationMessages,
  updateOperationBatch,
  type OperationMessage,
} from "./operation-messages";

const baseScope = { regionId: "RegionOne", projectId: "project-a" };
const baseScopeQuery = "project=project-a&region=RegionOne";

function launch(instanceId: string, scope = baseScope): OperationMessage {
  const request = {
    kind: "instance-launch" as const,
    resourceId: instanceId,
    scope,
    name: "launch-test",
  };
  return {
    ...request,
    key: operationKey(request),
    acceptedAt: 0,
    state: "pending",
    unread: false,
  };
}

describe("operation message history", () => {
  it("isolates pending and completed messages by region and normalized project", () => {
    const local = launch("id-a");
    const otherProject = launch("id-a", {
      ...baseScope,
      projectId: "project-b",
    });
    const otherRegion = launch("id-a", { ...baseScope, regionId: "RegionTwo" });
    const history = settleOperationMessage(
      [local, otherProject, otherRegion],
      otherProject.key,
      "failed",
    );
    expect(
      messagesForScope(history, { ...baseScope, projectId: "PROJECT-A" }),
    ).toEqual([local]);
    expect(messagesForScope(history, otherProject.scope)).toMatchObject([
      { state: "failed" },
    ]);
    expect(messagesForScope(history, null)).toEqual([]);
  });

  it("deduplicates registrations and ignores a second outcome", () => {
    const item = launch("id-a");
    const pending = addOperationMessage([], item);
    expect(addOperationMessage(pending, item)).toBe(pending);
    const completed = settleOperationMessage(pending, item.key, "succeeded");
    expect(completed).toMatchObject([{ state: "succeeded", unread: true }]);
    expect(settleOperationMessage(completed, item.key, "failed")).toBe(
      completed,
    );
  });

  it("links access changes to the parent share and suppresses a superseded grant", () => {
    const access = {
      kind: "share-access-change", shareId: "share-a", resourceId: "rule-a",
      scope: baseScope, name: "Share A",
    } as const;
    const grant = createOperationMessage({ ...access, action: "grant" }, 100, 1);
    const revoke = createOperationMessage({ ...access, action: "revoke" }, 200, 2);
    const otherScope = createOperationMessage({
      ...access, action: "grant", scope: { ...baseScope, projectId: "project-b" },
    }, 100, 3);
    expect(addOperationMessage([grant], grant)).toEqual([grant]);
    const history = addOperationMessage([grant, otherScope], revoke);
    expect(history).toMatchObject([revoke, { key: grant.key, state: "unverified", unread: false }, otherScope]);
    expect(unannouncedOperationMessages(history, new Set())).toEqual([]);
    expect(settleOperationMessage(history, grant.key, "succeeded", 300)).toBe(history);
    const [revoked] = settleOperationMessage(history, revoke.key, "succeeded", 300);
    const [granted] = settleOperationMessage([grant], grant.key, "succeeded", 300);
    expect(operationMessageDetails(revoked)).toMatchObject({
      title: "Share access revoked", href: "/shared-file-systems/shares/share-a#access-rules",
      actionLabel: "View access rules",
    });
    expect(operationMessageDetails(granted)).toMatchObject({ title: "Share access granted" });
  });

  it("links scoped DNS changes and ignores a pending version superseded by a newer edit", () => {
    const request = {
      kind: "dns-recordset-change", zoneId: "zone-a", resourceId: "record-a",
      zoneAccess: "shared", name: "test.example.org.", scope: baseScope,
    } as const;
    const create = createOperationMessage({ ...request, version: 1, operation: "create" }, 100, 1);
    const update = createOperationMessage({ ...request, version: 2, operation: "update" }, 200, 2);
    const history = addOperationMessage([create], update);
    expect(history[1]).toMatchObject({ state: "unverified", unread: false });
    expect(settleOperationMessage(history, create.key, "succeeded", 300)).toBe(history);
    expect(unannouncedOperationMessages(history, new Set())).toEqual([]);
    const [ready] = settleOperationMessage(history, update.key, "succeeded", 300);
    expect(operationMessageDetails(ready)).toMatchObject({
      title: "DNS recordset updated", serviceName: "DNS",
      href: "/dns/shared-zones/zone-a?recordset=record-a#zone-recordsets", actionLabel: "View recordset",
    });
    expect(operationMessageDetails(history[1])).toMatchObject({
      href: "/dns/shared-zones/zone-a#zone-recordsets", actionLabel: "View zone recordsets",
    });
  });

  it("keeps a volume deletion pending until it settles and only links to the resource on failure", () => {
    const request = {
      kind: "volume-delete" as const, scope: baseScope, name: "QA volume", resourceId: "volume-a", requestId: "req-delete",
    };
    const pending = createOperationMessage(request, 100, 1);
    expect(pending.state).toBe("pending");
    expect(createOperationMessage(request, 110, 2).key).toBe(pending.key);
    expect(createOperationMessage({ ...request, requestId: "req-retry" }, 120, 3).key).not.toBe(pending.key);
    const listLink = { href: "/compute/volumes", actionLabel: "View volumes" };
    expect(operationMessageDetails(pending)).toMatchObject({ ...listLink, title: "Volume deletion requested" });
    expect(operationMessageDetails(settleOperationMessage([pending], pending.key, "succeeded")[0]))
      .toMatchObject({ ...listLink, title: "Volume deleted" });
    expect(operationMessageDetails(settleOperationMessage([pending], pending.key, "unverified")[0]))
      .toMatchObject({ ...listLink, title: "Volume deletion not verified" });
    expect(operationMessageDetails(settleOperationMessage([pending], pending.key, "failed")[0]))
      .toMatchObject({ title: "Volume deletion failed", href: "/compute/volumes/volume-a", actionLabel: "View volume" });
  });

  it("only invalidates links to the exact deleted volume in the same project and region", () => {
    const request = { kind: "volume-create" as const, scope: baseScope, resourceId: "volume-a", name: "Same disk name" };
    const volume = createOperationMessage(request, 10, 1);
    const deletion = createOperationMessage({ ...request, kind: "volume-delete", resourceId: "VOLUME-A" }, 20, 2);
    const otherEntries = [
      createOperationMessage({ ...request, resourceId: "volume-b" }, 10, 1),
      createOperationMessage({ ...request, scope: { ...baseScope, projectId: "project-b" } }, 10, 1),
      createOperationMessage({ ...request, scope: { ...baseScope, regionId: "RegionTwo" } }, 10, 1),
      launch("volume-a"),
    ];
    for (const outcome of ["failed", "unverified"] as const) {
      const [, old] = settleOperationMessage([deletion, volume], deletion.key, outcome, 30);
      expect(old).toBe(volume);
    }
    const [deleted, pending, ...untouched] = settleOperationMessage([deletion, volume, ...otherEntries], deletion.key, "succeeded", 30);
    expect(untouched).toEqual(otherEntries);
    expect(pending).toEqual({ ...volume, deletedResources: ["volume"] });
    expect(deleted).not.toHaveProperty("deletedResources");
    const [lateReady] = settleOperationMessage([pending], pending.key, "succeeded", 40);
    expect(operationMessageDetails(lateReady)).toMatchObject({
      title: "Volume ready", deletedResource: { label: "Resource deleted" }, href: "/compute/volumes",
    });
    expect(addOperationMessage([deleted], volume)[0]).toEqual(pending);
  });

  it("preserves links to associated snapshots and instance activity", () => {
    const target = { scope: baseScope, resourceId: "volume-a", name: "QA volume" };
    const deleteMessage = createOperationMessage({ ...target, kind: "volume-delete" }, 100, 1);
    const attach = createOperationMessage({ ...target, kind: "volume-attachment-change", action: "attach", serverId: "instance-a" }, 10, 1);
    const snapshot = createOperationMessage({ ...target, kind: "volume-snapshot-create", sourceId: target.resourceId, resourceId: "snapshot-a" }, 20, 1);
    const history = settleOperationMessage([deleteMessage, attach, snapshot], deleteMessage.key, "succeeded", 200);
    const [failure] = settleOperationMessage(history, attach.key, "failed", 300);
    const [available] = settleOperationMessage(history, snapshot.key, "succeeded", 300);
    const [unknown] = settleOperationMessage(history, snapshot.key, "unverified", 300);
    expect(operationMessageDetails(failure)).toMatchObject({ href: `/compute/instances/instance-a/action-log?${baseScopeQuery}` });
    expect(operationMessageDetails(failure)).not.toHaveProperty("deletedResource");
    expect(operationMessageDetails(available)).toMatchObject({ href: "/compute/snapshots/snapshot-a" });
    expect(operationMessageDetails(available)).not.toHaveProperty("deletedResource");
    expect(operationMessageDetails(unknown)).toMatchObject({ href: "/compute/volumes", deletedResource: { label: "Resource deleted" } });
  });

  it("links restore outcomes to the destination and clears the detail link if it is deleted", () => {
    const target = { scope: baseScope, resourceId: "ad659c69-c0a0-4b56-8b09-32b5e5dab4dd", name: "Recovered disk" };
    const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
    const pending = createOperationMessage({ ...target, kind: "volume-backup-restore", requestId }, 10, 1);
    const [ready] = settleOperationMessage([pending], pending.key, "succeeded", 15);
    const [failed] = settleOperationMessage([pending], pending.key, "failed", 15);
    expect(operationMessageDetails(pending)).toMatchObject({ href: "/compute/volumes?name=Recovered+disk" });
    expect(operationMessageDetails(ready)).toMatchObject({ title: "Volume restored", href: `/compute/volumes/${target.resourceId}` });
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Volume restore failed", href: `/compute/volumes/${target.resourceId}`,
      diagnostic: { href: `/compute/volumes/messages?q=${requestId}` },
    });
    const deletion = createOperationMessage({ ...target, kind: "volume-delete" }, 20, 2);
    const [, old] = settleOperationMessage([deletion, ready], deletion.key, "succeeded", 25);
    expect(operationMessageDetails(old)).toMatchObject({ href: "/compute/volumes", deletedResource: { label: "Resource deleted" } });
  });

  it("retires only the exact backup link after confirmed deletion", () => {
    const target = { scope: baseScope, resourceId: "backup-a", sourceId: "volume-a", name: "Daily copy" };
    const create = createOperationMessage({ ...target, kind: "volume-backup-create" }, 10, 1);
    const [ready] = settleOperationMessage([create], create.key, "succeeded", 15);
    const sameName = createOperationMessage({ ...target, kind: "volume-backup-create", resourceId: "backup-b" }, 14, 2);
    const restored = createOperationMessage({ ...target, kind: "volume-backup-restore", resourceId: "destination" }, 17, 3);
    const deletion = createOperationMessage({ ...target, kind: "volume-backup-delete", backupName: target.name }, 20, 4);
    const foreign = createOperationMessage({ ...target, scope: { ...baseScope, projectId: "other" }, kind: "volume-backup-create" }, 10, 1);
    expect(operationMessageDetails(ready)).toMatchObject({ href: "/compute/backups?volume=volume-a&name=Daily+copy" });
    expect(settleOperationMessage([deletion, ready], deletion.key, "failed", 25)[1]).toBe(ready);
    expect(settleOperationMessage([deletion, ready], deletion.key, "unverified", 25)[1]).toBe(ready);
    const [deleted, old, ...others] = settleOperationMessage([deletion, ready, sameName, restored, foreign], deletion.key, "succeeded", 30);
    expect(operationMessageDetails(deleted)).toMatchObject({ title: "Volume backup deleted", href: "/compute/backups" });
    expect(operationMessageDetails(old)).toMatchObject({ href: "/compute/backups", deletedResource: { label: "Backup deleted" } });
    expect(others).toEqual([sameName, restored, foreign]);
  });

  it("reports a partial backup deletion and retains the failed backup's historical link", () => {
    const make = (resourceId: string) => {
      const request = createOperationMessage({
        resourceId, scope: baseScope, sourceId: "volume-a", name: "Daily copy", kind: "volume-backup-create",
      }, 10, 1);
      return settleOperationMessage([request], request.key, "succeeded", 15)[0];
    };
    const removed = make("backup-a");
    const kept = make("backup-b");
    const batch = createOperationMessage({
      resourceId: "batch-a", scope: baseScope, kind: "volume-backup-delete-batch", name: "Bulk backup deletion",
      targets: [removed, kept].map(({ resourceId }) => ({ id: resourceId, sourceId: "volume-a", backupName: "Daily copy" })),
    }, 20, 2);
    const [finished, old, survivor] = updateOperationBatch([batch, removed, kept], batch.key, [
      { id: removed.resourceId, outcome: "succeeded" }, { id: kept.resourceId, outcome: "failed" },
    ], 30);
    expect(operationMessageDetails(finished)).toMatchObject({ title: "Backup deletion incomplete", reason: "1 deleted; 1 failed", href: "/compute/backups" });
    expect(operationMessageDetails(old)).toMatchObject({ href: "/compute/backups", deletedResource: { label: "Backup deleted" } });
    expect(survivor).toBe(kept);
  });

  it("invalidates a snapshot detail only after confirmation for its exact kind, source, and scope", () => {
    const snapshot = {
      kind: "volume-snapshot-create" as const, scope: baseScope, resourceId: "snapshot-a", sourceId: "volume-a", name: "Snapshot",
    };
    const create = createOperationMessage(snapshot, 10, 1);
    const [ready] = settleOperationMessage([create], create.key, "succeeded", 15);
    const checkDeletion = (overrides = {}) => createOperationMessage({ ...snapshot, kind: "volume-snapshot-delete", ...overrides }, 20, 2);
    const deletion = checkDeletion();
    expect(operationMessageDetails(ready)).toMatchObject({ href: "/compute/snapshots/snapshot-a" });
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage([deletion, ready], deletion.key, outcome, 30)[1]).toBe(ready);
    }
    for (const other of [
      checkDeletion({ kind: "share-snapshot-delete" }),
      checkDeletion({ scope: { ...baseScope, projectId: "project-b" } }),
      checkDeletion({ scope: { ...baseScope, regionId: "RegionTwo" } }),
      checkDeletion({ sourceId: "another-volume" }),
      checkDeletion({ resourceId: "another-snapshot" }),
    ]) {
      expect(settleOperationMessage([other, ready], other.key, "succeeded", 30)[1]).toBe(ready);
    }
    const [, old] = settleOperationMessage([deletion, ready], deletion.key, "succeeded", 30);
    expect(old).toEqual({ ...ready, deletedResources: ["volume-snapshot"] });
    expect(operationMessageDetails(old)).toMatchObject({
      title: "Volume snapshot ready", deletedResource: { label: "Resource deleted" }, href: "/compute/snapshots",
    });
  });

  it("keeps independent deletion markers when snapshot creation links to the source instead", () => {
    const request = { scope: baseScope, resourceId: "snapshot-a", sourceId: "volume-a", name: "Snapshot" };
    const create = createOperationMessage({ ...request, kind: "volume-snapshot-create" }, 10, 1);
    const snapshotDelete = createOperationMessage({ ...request, kind: "volume-snapshot-delete" }, 20, 2);
    const volumeDelete = createOperationMessage({ ...request, resourceId: request.sourceId, kind: "volume-delete" }, 25, 3);
    const afterSnapshot = settleOperationMessage([create, snapshotDelete, volumeDelete], snapshotDelete.key, "succeeded", 30);
    const [unknown] = settleOperationMessage(afterSnapshot, create.key, "unverified", 35);
    expect(operationMessageDetails(unknown)).toMatchObject({ href: "/compute/volumes/volume-a" });
    expect(operationMessageDetails(unknown)).not.toHaveProperty("deletedResource");
    const [, both] = settleOperationMessage([unknown, volumeDelete], volumeDelete.key, "succeeded", 40);
    expect(both.deletedResources).toEqual(["volume-snapshot", "volume"]);
    expect(operationMessageDetails(both)).toMatchObject({ href: "/compute/volumes", deletedResource: { label: "Resource deleted" } });
  });

  it("invalidates only successfully deleted volumes during a partially checked batch", () => {
    const first = createOperationMessage({ kind: "volume-create", scope: baseScope, resourceId: "volume-a", name: "Disk" }, 10, 1);
    const second = createOperationMessage({ ...first, resourceId: "volume-b" }, 10, 1);
    const batch = createOperationMessage({
      kind: "volume-delete-batch", scope: baseScope, resourceId: "batch", name: "Bulk volume deletion",
      targets: [{ id: first.resourceId }, { id: second.resourceId, requestId: "req-b" }],
    }, 20, 1);
    const pending = updateOperationBatch([batch, first, second], batch.key, [{ id: first.resourceId, outcome: "succeeded" }], 30);
    expect(pending[1]).toMatchObject({ deletedResources: ["volume"] });
    expect(pending[2]).toBe(second);
    expect(operationMessageDetails(pending[0])).toMatchObject({ title: "Deleting 2 volumes", reason: "1 of 2 checked" });
    expect(updateOperationBatch(pending, batch.key, [{ id: second.resourceId, outcome: "succeeded" }], 40)).toBe(pending);
    expect(unannouncedOperationMessages(pending, new Set())).toEqual([]);
    const finished = updateOperationBatch(pending, batch.key, [{ id: second.resourceId, requestId: "req-b", outcome: "failed" }], 40);
    expect(unannouncedOperationMessages(finished, new Set())).toEqual([finished[0]]);
    expect(operationMessageDetails(finished[0])).toMatchObject({
      title: "Volume deletion incomplete", reason: "1 deleted; 1 failed", href: "/compute/volumes",
    });
    expect(finished[2]).toBe(second);
    const [expired] = updateOperationBatch(pending, batch.key, [], 40, true);
    expect(operationMessageDetails(expired)).toMatchObject({ title: "Volume deletion not verified", reason: "1 deleted; 1 not verified" });
  });

  it.each([
    ["volume-snapshot-delete", "Volume snapshot", "deleted", "/compute/snapshots"],
    ["share-snapshot-delete", "Share snapshot", "removed", "/shared-file-systems/snapshots"],
  ] as const)("links %s to the list unless the failed snapshot still exists", (kind, resource, verb, list) => {
    const request = {
      kind, sourceId: "source-a", resourceId: "snapshot-a", scope: baseScope, name: "QA snapshot",
    };
    const pending = createOperationMessage(request, 100, 1);
    const second = createOperationMessage(request, 200, 2);
    expect(second.key).not.toBe(pending.key);
    for (const [outcome, title] of [
      ["succeeded", `${resource} ${verb}`],
      ["unverified", `${resource} deletion not verified`],
    ] as const) {
      const [message] = settleOperationMessage([pending], pending.key, outcome, 300);
      expect(operationMessageDetails(message)).toMatchObject({
        title, href: list, actionLabel: "View snapshots",
      });
    }
    const [failed] = settleOperationMessage([pending], pending.key, "failed", 300);
    expect(operationMessageDetails(failed)).toMatchObject({
      title: `${resource} deletion failed`, href: `${list}/snapshot-a`, actionLabel: "View snapshot",
    });
  });

  it("keeps grouped snapshot deletion pending until resolved and then links to the snapshot list", () => {
    const batch = createOperationMessage({
      kind: "volume-snapshot-delete-batch", scope: baseScope, resourceId: "batch", name: "Bulk snapshot deletion",
      targets: [{ id: "snapshot-a", sourceId: "volume-a" }, { id: "snapshot-b", sourceId: "volume-a" }],
    }, 10, 1);
    const partial = updateOperationBatch([batch], batch.key, [{ id: "snapshot-a", outcome: "succeeded" }], 20);
    expect(operationMessageDetails(partial[0])).toMatchObject({ title: "Deleting 2 snapshots", reason: "1 of 2 checked" });
    expect(unannouncedOperationMessages(partial, new Set())).toEqual([]);
    const [settled] = updateOperationBatch(partial, batch.key, [{ id: "snapshot-b", outcome: "succeeded" }], 30);
    expect(operationMessageDetails(settled)).toMatchObject({ title: "2 snapshots deleted", href: "/compute/snapshots", actionLabel: "View snapshots" });
    const [mixed] = updateOperationBatch(partial, batch.key, [{ id: "snapshot-b", outcome: "failed" }], 30);
    expect(operationMessageDetails(mixed)).toMatchObject({ title: "Snapshot deletion incomplete", reason: "1 deleted; 1 failed" });
  });

  it("publishes one bulk power result after resolving each exact receipt", () => {
    const targets = [
      { id: "vm-a", requestId: "req-start-a" },
      { id: "vm-b", requestId: "req-start-b" },
    ];
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action: "start", targets, resourceId: "batch-a",
      scope: baseScope, name: "Bulk start",
    }, 100, 1);
    const history = [batch];
    expect(updateOperationBatch(history, batch.key, [
      { ...targets[0], requestId: "stale-request", outcome: "failed" },
    ], 200)).toBe(history);
    const partial = updateOperationBatch(history, batch.key, [{ ...targets[0], outcome: "succeeded" }], 300);
    expect(partial[0]).toMatchObject({
      state: "pending", unread: false, targets: [{ ...targets[0], outcome: "succeeded" }, targets[1]],
    });
    expect(operationMessageDetails(partial[0]).reason).toBe("1 of 2 checked");
    expect(unannouncedOperationMessages(partial, new Set())).toEqual([]);
    const finished = updateOperationBatch(partial, batch.key, [
      { ...targets[0], outcome: "failed" },
      { ...targets[1], outcome: "succeeded" },
    ], 400);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ state: "succeeded", completedAt: 400, unread: true });
    expect(operationMessageDetails(finished[0])).toMatchObject({
      title: "2 instances started", href: "/compute/instances",
    });
    expect(updateOperationBatch(finished, batch.key, [], 500, true)).toBe(finished);
  });

  it.each([
    ["pause", "paused"], ["unpause", "unpaused"],
    ["suspend", "suspended"], ["resume", "resumed"],
    ["lock", "locked"], ["unlock", "unlocked"],
  ] as const)("labels single and batch %s outcomes without changing their links", (action, success) => {
    const targets = [
      { id: "vm-a", requestId: "req-action-a" },
      { id: "vm-b", requestId: "req-action-b" },
    ];
    const single = createOperationMessage({
      kind: `instance-${action}`, resourceId: "vm-a", requestId: "req-action-a",
      scope: baseScope, name: "Instance A",
    }, 100, 1);
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action, targets, resourceId: "batch-a",
      scope: baseScope, name: `Bulk ${action}`,
    }, 100, 2);
    const [ready] = settleOperationMessage([single], single.key, "succeeded", 200);
    expect(operationMessageDetails(ready)).toMatchObject({
      title: `Instance ${success}`, href: `/compute/instances/vm-a/overview?${baseScopeQuery}`, serviceName: "Compute",
    });
    const [finished] = updateOperationBatch([batch], batch.key,
      targets.map((target) => ({ ...target, outcome: "succeeded" })), 200);
    expect(operationMessageDetails(finished)).toMatchObject({
      title: `2 instances ${success}`, href: "/compute/instances", serviceName: "Compute",
    });
  });

  it("links deletion notifications to the list even when the detail page no longer exists", () => {
    const scope = baseScope;
    const targets = [
      { id: "vm-a", requestId: "req-delete-a" },
      { id: "vm-b", requestId: "req-delete-b" },
    ];
    const single = createOperationMessage({
      kind: "instance-delete", resourceId: targets[0].id, requestId: targets[0].requestId, scope, name: "Instance A",
    }, 100, 1);
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action: "delete", targets, resourceId: "batch-a", scope, name: "Bulk delete",
    }, 100, 2);
    const listLink = { href: "/compute/instances", actionLabel: "View instances" };

    for (const [outcome, title] of [
      ["succeeded", "Instance deleted"], ["failed", "Instance deletion failed"],
      ["unverified", "Instance deletion not verified"],
    ] as const) {
      const [finished] = settleOperationMessage([single], single.key, outcome, 200);
      expect(operationMessageDetails(finished)).toMatchObject({ ...listLink, title });
    }

    const [mixed] = updateOperationBatch([batch], batch.key, [
      { ...targets[0], outcome: "succeeded" }, { ...targets[1], outcome: "failed" },
    ], 200);
    expect(operationMessageDetails(mixed)).toMatchObject({
      ...listLink, title: "1 of 2 failed to delete", reason: "1 succeeded, 1 failed, 0 not verified",
    });
    const [success] = updateOperationBatch([batch], batch.key,
      targets.map((target) => ({ ...target, outcome: "succeeded" })), 200);
    expect(operationMessageDetails(success)).toMatchObject({ ...listLink, title: "2 instances deleted" });
  });

  it("preserves confirmed failures and labels only unresolved targets not verified at the deadline", () => {
    const targets = [
      { id: "vm-a", requestId: "req-stop-a" },
      { id: "vm-b", requestId: "req-stop-b" },
      { id: "vm-c", requestId: "req-stop-c" },
    ];
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action: "stop", targets, resourceId: "batch-b",
      scope: baseScope, name: "3 of 4 requests tracked",
    }, 100, 1);
    const partial = updateOperationBatch([batch], batch.key, [
      { ...targets[0], outcome: "succeeded" },
      { ...targets[1], outcome: "failed" },
    ], 200);
    const [expired] = updateOperationBatch(partial, batch.key, [], 600_100, true);
    expect(expired.state).toBe("failed");
    expect(operationMessageDetails(expired)).toMatchObject({
      title: "1 of 3 failed to stop",
      actionLabel: "View activity",
      href: `/compute/instances/vm-b/action-log?${baseScopeQuery}`,
      reason: "1 succeeded, 1 failed, 1 not verified",
    });
    const [unverified] = updateOperationBatch([batch], batch.key, [], 600_100, true);
    expect(operationMessageDetails(unverified)).toMatchObject({
      title: "Could not verify stop for 3 instances",
      href: "/compute/instances",
      reason: "0 succeeded, 0 failed, 3 not verified",
    });
  });

  it("reports the observed completion time without changing the original acceptance time", () => {
    const item = launch("id-a");
    const pending = addOperationMessage([], item);
    const [finished] = settleOperationMessage(pending, item.key, "succeeded", 90_000);
    expect(finished).toMatchObject({ acceptedAt: 0, completedAt: 90_000 });
    const acknowledged = createOperationMessage({
      kind: "s3-bucket-create", resourceId: "example-bucket", name: "example-bucket", scope: baseScope,
    }, 100_000, 1);
    expect(acknowledged).toMatchObject({ acceptedAt: 100_000, completedAt: 100_000 });
  });

  it("dismisses one or all completed notifications without changing pending or out-of-scope work", () => {
    const pending = launch("pending");
    const localFirst = launch("local-first");
    const localSecond = launch("local-second");
    const otherScope = launch("other-scope", { ...baseScope, projectId: "project-b" });
    const [doneFirst] = settleOperationMessage([localFirst], localFirst.key, "succeeded", 10_000);
    const [doneSecond] = settleOperationMessage([localSecond], localSecond.key, "failed", 20_000);
    const [doneElsewhere] = settleOperationMessage([otherScope], otherScope.key, "succeeded", 30_000);
    const history = [pending, doneFirst, doneSecond, doneElsewhere];
    const scopeKey = operationScopeKey(baseScope);

    expect(dismissOperationMessages(history, scopeKey, pending.key)).toEqual(history);
    expect(dismissOperationMessages(history, null)).toBe(history);
    const [stillPending, dismissed, stillFailed, elsewhere] = dismissOperationMessages(history, scopeKey, doneFirst.key);
    expect(stillPending).toBe(pending);
    expect(dismissed).toEqual({ ...doneFirst, dismissed: true, unread: false });
    expect(stillFailed).toBe(doneSecond);
    expect(elsewhere).toBe(doneElsewhere);
    expect(dismissOperationMessages(history, scopeKey)).toEqual([
      pending,
      { ...doneFirst, dismissed: true, unread: false },
      { ...doneSecond, dismissed: true, unread: false },
      doneElsewhere,
    ]);
  });

  it("can consume a muted outcome without clearing unread history or later replaying its toast", () => {
    const pending = launch("pending");
    const [ready] = settleOperationMessage([launch("ready")], launch("ready").key, "succeeded", 10_000);
    const history = [pending, ready, { ...ready, key: "dismissed", dismissed: true }];
    const announced = new Set<string>();
    for (const { key } of unannouncedOperationMessages(history, announced)) announced.add(key);
    expect(announced).toEqual(new Set([ready.key]));
    expect(ready.unread).toBe(true);
    expect(unannouncedOperationMessages(history, announced)).toEqual([]);
  });

  it.each([
    ["instance-start", "started"],
    ["instance-stop", "stopped"],
    ["instance-reboot", "rebooted"],
  ] as const)("keeps %s receipts distinct and routes failures to Activity", (kind, result) => {
    const request = {
      kind, resourceId: "vm-a", name: "test VM", requestId: "req-power-a", scope: baseScope,
    };
    const first = createOperationMessage(request, 0, 1);
    const pending = addOperationMessage([], first);
    expect(addOperationMessage(pending, createOperationMessage(request, 1, 2))).toBe(pending);
    const [ready] = settleOperationMessage(pending, first.key, "succeeded");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: `Instance ${result}`, href: `/compute/instances/vm-a/overview?${baseScopeQuery}`,
    });
    const second = createOperationMessage({ ...request, requestId: "req-power-b" }, 2, 3);
    const [failed] = settleOperationMessage(addOperationMessage([ready], second), second.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      actionLabel: "View activity", href: `/compute/instances/vm-a/action-log?${baseScopeQuery}`,
    });
  });

  it("uses the rebuild request ID for repeat rebuilds and links failed outcomes to Activity", () => {
    const request = {
      kind: "instance-rebuild", resourceId: "vm-a", name: "test VM",
      imageId: "image-a", bootVolumeId: "boot-a", requestId: "req-rebuild-a", scope: baseScope,
    } as const;
    const first = createOperationMessage(request, 0, 1);
    expect(first.state).toBe("pending");
    const pending = addOperationMessage([], first);
    expect(addOperationMessage(pending, createOperationMessage(request, 1, 2))).toBe(pending);
    const [ready] = settleOperationMessage(pending, first.key, "succeeded");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: "Instance rebuilt", href: `/compute/instances/vm-a/overview?${baseScopeQuery}`,
    });
    const requestId = "req-3a80cfde-1504-402c-8e7c-83961f217003";
    const second = createOperationMessage({ ...request, requestId }, 2, 3);
    const [failed] = settleOperationMessage(addOperationMessage([ready], second), second.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Instance rebuild failed", href: `/compute/instances/vm-a/action-log?request=${requestId}&${baseScopeQuery}`,
    });
  });

  it("keeps repeated attachments and detachments distinct for the same volume", () => {
    const requestId = "req-3a80cfde-1504-402c-8e7c-83961f217003";
    const request = {
      kind: "volume-attachment-change", action: "attach", resourceId: "volume-a",
      serverId: "server-a", scope: baseScope, name: "test disk", requestId,
    } as const;
    const attach = createOperationMessage(request, 0, 1);
    const pending = addOperationMessage([], attach);
    expect(addOperationMessage(pending, createOperationMessage(request, 1, 2))).toBe(pending);
    expect(operationMessageDetails(attach)).toMatchObject({
      actionLabel: "View attachments", href: `/compute/volumes/volume-a?${baseScopeQuery}#volume-attachments-heading`,
    });
    const [attached] = settleOperationMessage(pending, attach.key, "succeeded");
    expect(operationMessageDetails(attached)).toMatchObject({
      title: "Volume attached", actionLabel: "View attachments",
      href: `/compute/volumes/volume-a?instance=server-a&${baseScopeQuery}#volume-attachments-heading`,
    });
    const detach = createOperationMessage({ ...request, action: "detach", requestId: "req-detach-a" }, 2, 3);
    const [detached] = settleOperationMessage([detach, attached], detach.key, "succeeded");
    expect(operationMessageDetails(detached)).toMatchObject({
      title: "Volume detached", href: `/compute/volumes/volume-a?${baseScopeQuery}#volume-attachments-heading`,
    });
    const [failed] = settleOperationMessage([detach, attached], detach.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Volume detachment failed", href: `/compute/instances/server-a/action-log?${baseScopeQuery}`,
    });
    const [unverified] = settleOperationMessage(pending, attach.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({
      actionLabel: "View activity", href: `/compute/instances/server-a/action-log?request=${requestId}&${baseScopeQuery}`,
    });
    const deletion = createOperationMessage({ ...request, kind: "volume-delete" }, 5, 6);
    const [, removed] = settleOperationMessage([deletion, attached], deletion.key, "succeeded");
    expect(operationMessageDetails(removed)).toMatchObject({
      href: "/compute/volumes", deletedResource: { label: "Resource deleted" },
    });
    const attachAgain = createOperationMessage({ ...request, serverId: "server-b", requestId: "req-attach-b" }, 3, 4);
    expect(addOperationMessage([detached, attached], attachAgain)).toHaveLength(3);
  });

  it("keeps a grouped interface change in one entry and links to the instance", () => {
    const request = {
      kind: "instance-interface-change", action: "detach", resourceId: "vm-a",
      scope: baseScope, name: "test VM", requestId: "req-detach-a",
      ports: [{ portId: "port-a", requestId: "req-detach-a" }, { portId: "port-b", requestId: "req-detach-b" }],
    } as const;
    const detach = createOperationMessage({ ...request, ports: [...request.ports] }, 0, 1);
    const pending = addOperationMessage([], detach);
    expect(addOperationMessage(pending, detach)).toBe(pending);
    expect(operationMessageDetails(pending[0]).title).toBe("Interface detachments requested");
    const [ready] = settleOperationMessage(pending, detach.key, "succeeded");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: "Interfaces detached", href: `/compute/instances/vm-a/interfaces?${baseScopeQuery}`, actionLabel: "View interfaces",
    });
    for (const outcome of ["failed", "unverified"] as const) {
      const [issue] = settleOperationMessage(pending, detach.key, outcome);
      expect(operationMessageDetails(issue)).toMatchObject({
        href: `/compute/instances/vm-a/action-log?${baseScopeQuery}`, actionLabel: "View activity",
      });
    }
    const attach = createOperationMessage({
      ...request, action: "attach", requestId: "req-attach", ports: [{ portId: "port-a", requestId: "req-attach" }],
    }, 1, 2);
    expect(addOperationMessage([ready], attach)).toHaveLength(2);
  });

  it("focuses a confirmed single attach and does not focus pending, failed, or detached ports", () => {
    const portId = "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29202";
    const pending = createOperationMessage({
      kind: "instance-interface-change", action: "attach", resourceId: "vm-a",
      scope: baseScope, name: "test VM", requestId: "req-attach",
      ports: [{ portId, requestId: "req-attach" }],
    }, 0, 1);
    const interfacesHref = `/compute/instances/vm-a/interfaces?${baseScopeQuery}`;
    expect(operationMessageDetails(pending)).toMatchObject({
      href: interfacesHref, actionLabel: "View interfaces",
    });
    const [succeeded] = settleOperationMessage([pending], pending.key, "succeeded");
    const [failed] = settleOperationMessage([pending], pending.key, "failed");
    expect(operationMessageDetails(succeeded)).toMatchObject({
      href: `/compute/instances/vm-a/interfaces?port=${portId}&${baseScopeQuery}#instance-interfaces-heading`,
      actionLabel: "View interface",
    });
    expect(operationMessageDetails(failed)).toMatchObject({
      href: `/compute/instances/vm-a/action-log?${baseScopeQuery}`,
      actionLabel: "View activity",
    });
    const detach = createOperationMessage({
      kind: "instance-interface-change", action: "detach", resourceId: "vm-a",
      scope: baseScope, name: "test VM", requestId: "req-detach",
      ports: [{ portId, requestId: "req-detach" }],
    }, 1, 2);
    const [detached] = settleOperationMessage([detach], detach.key, "succeeded");
    expect(operationMessageDetails(detached)).toMatchObject({
      href: interfacesHref, actionLabel: "View interfaces",
    });
  });

  it("retargets only links to the deleted instance, keeping independent images and volumes", () => {
    const request = { name: "Instance with data", scope: baseScope, resourceId: "vm-a" };
    const remove = createOperationMessage({ ...request, kind: "instance-delete", requestId: "req-delete" }, 2, 1);
    const interfaces = createOperationMessage({
      ...request, kind: "instance-interface-change", action: "attach", ports: [{ portId: "port-a", requestId: "req-if" }],
    }, 0, 1);
    const snapshot = createOperationMessage({
      ...request, kind: "instance-snapshot-create", instanceId: request.resourceId, resourceId: "image-a", bootVolumeId: null,
    }, 0, 1);
    const attachment = createOperationMessage({
      ...request, kind: "volume-attachment-change", action: "attach", serverId: request.resourceId,
      resourceId: "volume-a", requestId: "req-3a80cfde-1504-402c-8e7c-83961f217003",
    }, 0, 1);
    const otherScope = launch(request.resourceId, { ...baseScope, projectId: "other-project" });
    const otherRegion = launch(request.resourceId, { ...baseScope, regionId: "RegionTwo" });
    const notDeleted = launch("different-vm");
    const completed = (entry: OperationMessage, outcome: "succeeded" | "failed") =>
      settleOperationMessage([entry], entry.key, outcome, 1)[0];
    const applyDeletion = (entries: OperationMessage[]) =>
      settleOperationMessage([remove, ...entries], remove.key, { state: "succeeded", permanentlyDeleted: true }, 3).slice(1);

    const failedAttachment = completed(attachment, "failed");
    expect(operationMessageDetails(failedAttachment).href).toBe(
      `/compute/instances/vm-a/action-log?request=${attachment.requestId}&${baseScopeQuery}`,
    );
    const result = applyDeletion([
      completed(launch(request.resourceId), "succeeded"),
      completed(interfaces, "succeeded"),
      completed(snapshot, "failed"),
      failedAttachment,
    ]);
    for (const entry of result) {
      expect(operationMessageDetails(entry)).toMatchObject({ href: "/compute/instances", actionLabel: "View instances" });
    }
    const [image, volume, ...unchanged] = applyDeletion([
      completed(snapshot, "succeeded"), completed(attachment, "succeeded"), otherScope, otherRegion, notDeleted,
    ]);
    expect(operationMessageDetails(image)).toMatchObject({ href: "/compute/images/image-a", actionLabel: "View image" });
    expect(operationMessageDetails(volume)).toMatchObject({
      href: `/compute/volumes/volume-a?instance=vm-a&${baseScopeQuery}#volume-attachments-heading`,
      actionLabel: "View attachments",
    });
    expect(unchanged).toEqual([otherScope, otherRegion, notDeleted]);
  });

  it.each([
    ["key", "Symmetric key"],
    ["asymmetric", "Asymmetric key pair"],
  ] as const)("links a verified %s outcome to its exact order, never a payload", (orderType, title) => {
    const order = createOperationMessage({
      kind: "barbican-order-create", resourceId: "order-a", orderType,
      name: "test order", scope: baseScope,
    }, 0, 1);
    const pending = addOperationMessage([], order);
    expect(addOperationMessage(pending, order)).toBe(pending);
    const [ready] = settleOperationMessage(pending, order.key, "succeeded");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: `${title} generated`, href: "/key-manager/orders/order-a", actionLabel: "View order",
    });
    const [failed] = settleOperationMessage(pending, order.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: `${title} generation failed`, href: "/key-manager/orders/order-a",
    });
    const [unverified] = settleOperationMessage(pending, order.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({ href: "/key-manager/orders" });
  });

  it("keeps Magnum entries pending over the provisioning window and isolates their links", () => {
    const cluster = createOperationMessage({
      kind: "magnum-cluster-create", resourceId: "cluster-a", timeoutMinutes: 45,
      name: "test cluster", scope: baseScope,
    }, 0, 1);
    const group = createOperationMessage({
      kind: "magnum-node-group-create", resourceId: "group-a", clusterId: "cluster-a",
      name: "test workers", scope: baseScope,
    }, 0, 2);
    expect(operationReadbackTiming(cluster)).toEqual({ interval: 20_000, deadline: 50 * 60_000 });
    expect(operationReadbackTiming({ ...cluster, kind: "magnum-cluster-create", timeoutMinutes: 0 }).deadline).toBe(65 * 60_000);
    expect(operationReadbackTiming(group)).toEqual({ interval: 20_000, deadline: 60 * 60_000 });
    expect(operationReadbackTiming(launch("instance-a"))).toEqual({ interval: 5_000, deadline: 10 * 60_000 });
    const pending = addOperationMessage([cluster], group);
    expect(addOperationMessage(pending, group)).toBe(pending);
    const [created] = settleOperationMessage(pending, cluster.key, "succeeded");
    expect(operationMessageDetails(created)).toMatchObject({
      title: "Cluster created", href: "/kubernetes/clusters/cluster-a/overview",
    });
    const [failed] = settleOperationMessage(pending, group.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Node group creation failed", href: "/kubernetes/clusters/cluster-a/node-groups/group-a",
    });
    const [unverified] = settleOperationMessage(pending, group.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({
      title: "Node group creation not verified", href: "/kubernetes/clusters/cluster-a/node-groups",
    });
  });

  it("tracks repeated shelving requests separately and links to the instance or its Activity", () => {
    const request = {
      kind: "instance-shelve", resourceId: "instance-a", scope: baseScope,
      name: "Instance A", requestId: "req-shelve-a",
    } as const;
    const first = createOperationMessage(request, 0, 1);
    const pending = addOperationMessage([], first);
    expect(addOperationMessage(pending, createOperationMessage(request, 1, 2))).toBe(pending);
    const [shelved] = settleOperationMessage(pending, first.key, "succeeded");
    expect(operationMessageDetails(shelved)).toMatchObject({
      title: "Instance shelved", href: `/compute/instances/instance-a/overview?${baseScopeQuery}`,
    });
    const restore = createOperationMessage({
      ...request, kind: "instance-unshelve", requestId: "req-unshelve-a",
    }, 2, 3);
    const [unshelved] = settleOperationMessage([restore], restore.key, "succeeded");
    expect(operationMessageDetails(unshelved)).toMatchObject({
      title: "Instance unshelved", href: `/compute/instances/instance-a/overview?${baseScopeQuery}`,
    });
    const [failed] = settleOperationMessage([restore], restore.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Instance unshelve failed", actionLabel: "View activity",
      href: `/compute/instances/instance-a/action-log?${baseScopeQuery}`,
    });
    const second = createOperationMessage({ ...request, requestId: "req-shelve-b" }, 3, 4);
    expect(addOperationMessage([unshelved, shelved], second)).toHaveLength(3);
  });

  it("routes zone import outcomes to history and verified exports to the exact task", () => {
    const importTask = createOperationMessage({
      kind: "dns-zone-import", resourceId: "import-a", name: "example.zone", scope: baseScope,
    }, 0, 1);
    const exportTask = createOperationMessage({
      kind: "dns-zone-export", resourceId: "export-a", zoneId: "zone-a", name: "example.test.", scope: baseScope,
    }, 0, 2);
    expect(importTask.state).toBe("pending");
    const [imported] = settleOperationMessage([importTask], importTask.key, "succeeded");
    expect(operationMessageDetails(imported)).toMatchObject({
      title: "DNS zone imported",
      href: "/dns/imports",
    });
    const [failed] = settleOperationMessage([importTask], importTask.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "DNS zone import failed",
      href: "/dns/imports",
    });
    const [exported] = settleOperationMessage([exportTask], exportTask.key, "succeeded");
    expect(operationMessageDetails(exported)).toMatchObject({
      title: "DNS zone file ready",
      href: "/dns/zones/zone-a?export=export-a",
      actionLabel: "Open export",
    });
    const [unverified] = settleOperationMessage([exportTask], exportTask.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({
      title: "DNS zone export not verified",
      href: "/dns/zones/zone-a",
    });
  });

  it("keeps a single outcome for a reservation and links to the verified failed instance", () => {
    const batch = createOperationMessage({
      kind: "instance-launch-batch",
      instanceCount: 5,
      resourceId: "r-abcdef12",
      name: "test batch",
      scope: baseScope,
    }, 0, 1);
    const pending = addOperationMessage([], batch);
    expect(addOperationMessage(pending, batch)).toBe(pending);
    expect(operationMessageDetails(batch)).toMatchObject({
      title: "Launching 5 instances",
      href: "/compute/instances",
    });
    const completed = settleOperationMessage(pending, batch.key, {
      state: "failed",
      batch: { failedCount: 3, failedInstanceId: "id-a" },
    });
    expect(completed).toHaveLength(1);
    expect(operationMessageDetails(completed[0])).toMatchObject({
      title: "3 of 5 instances failed to launch",
      href: `/compute/instances/id-a/action-log?${baseScopeQuery}`,
      actionLabel: "View activity",
    });
    expect(settleOperationMessage(completed, batch.key, "succeeded")).toBe(completed);
  });

  it("uses a short reason only for a recognized instance failure", () => {
    const item = launch("id-a");
    const failed = settleOperationMessage([item], item.key, {
      state: "failed",
      reason: "nova-no-valid-host",
    })[0];
    expect(operationMessageDetails(failed)).toMatchObject({
      reason: "No suitable compute host was available.",
      actionLabel: "View activity",
    });
    const generic = settleOperationMessage([item], item.key, "failed")[0];
    expect(operationMessageDetails(generic)).not.toHaveProperty("reason");
    expect(operationMessageDetails(generic).actionLabel).toBe("View activity");
  });

  it("does not treat an instance awaiting review as a completed resize", () => {
    const resize = createOperationMessage({
      kind: "instance-resize", resourceId: "instance-a", flavorId: "flavor-b",
      scope: baseScope, name: "Instance A", requestId: "req-resize-a",
    }, 0, 1);
    const [review] = settleOperationMessage([resize], resize.key, "review-required");
    expect(operationMessageDetails(review)).toMatchObject({
      title: "Instance resize ready to review", actionLabel: "Review resize", href: `/compute/instances/instance-a/overview?${baseScopeQuery}`,
    });
    const [failed] = settleOperationMessage([resize], resize.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: "Instance resize failed", href: `/compute/instances/instance-a/action-log?${baseScopeQuery}`,
    });
  });

  it("tracks repeat resizes without accepting a stale outcome", () => {
    const request = { kind: "share-resize", resourceId: "share-a", scope: baseScope, direction: "extend", name: "Share A" } as const;
    const first = createOperationMessage({ ...request, size: 2, requestId: "req-a" }, 0, 1);
    const pending = addOperationMessage([], first);
    expect(addOperationMessage(pending, createOperationMessage({ ...request, size: 2, requestId: "req-a" }, 1, 2))).toBe(pending);
    const second = createOperationMessage({ ...request, size: 3, requestId: "req-b" }, 2, 3);
    const current = addOperationMessage(pending, second);
    expect(current).toMatchObject([{ state: "pending" }, { state: "unverified", unread: false }]);
    expect(settleOperationMessage(current, first.key, "succeeded")).toBe(current);
    const [done] = settleOperationMessage(current, second.key, "succeeded");
    expect(operationMessageDetails(done)).toMatchObject({ title: "Share resize complete", reason: "Capacity: 3 GiB" });
  });

  it.each([undefined, "not-a-nova-receipt", "req-3a80cfde-1504-402c-8e7c-83961f217003"])(
    "keeps one snapshot outcome and links to the image only after readiness (request: %s)", (requestId) => {
    const activityQuery = requestId?.startsWith("req-") ? `request=${requestId}&${baseScopeQuery}` : baseScopeQuery;
    const activityHref = `/compute/instances/instance-a/action-log?${activityQuery}`;
    const snapshot = createOperationMessage({
      kind: "instance-snapshot-create",
      resourceId: "image-a",
      instanceId: "instance-a",
      bootVolumeId: null,
      scope: baseScope,
      name: "test snapshot",
      requestId,
    }, 0, 1);
    const pending = addOperationMessage([], snapshot);
    expect(addOperationMessage(pending, snapshot)).toBe(pending);
    expect(operationMessageDetails(snapshot)).toMatchObject({
      title: "Instance snapshot requested",
      href: activityHref,
    });
    const ready = settleOperationMessage(pending, snapshot.key, "succeeded");
    expect(operationMessageDetails(ready[0])).toMatchObject({
      title: "Instance snapshot ready",
      href: "/compute/images/image-a",
      actionLabel: "View image",
    });
    for (const [outcome, title] of [["failed", "failed"], ["unverified", "not verified"]] as const) {
      const [settled] = settleOperationMessage(pending, snapshot.key, outcome);
      expect(operationMessageDetails(settled)).toMatchObject({
        title: `Instance snapshot ${title}`,
        href: activityHref,
        actionLabel: "View activity",
      });
    }
  });

  it.each([
    ["octavia-listener-create", "Listener", "listeners", "View listener"],
    ["octavia-pool-create", "Pool", "pools", "View pool"],
  ] as const)("keeps one %s outcome and only links to verified components", (kind, label, segment, actionLabel) => {
    const item = createOperationMessage({
      kind,
      resourceId: "child-a",
      loadBalancerId: "parent-a",
      scope: baseScope,
      name: "component-a",
    }, 0, 1);
    const parentHref = "/networking/load-balancers/parent-a";
    const childHref = `${parentHref}/${segment}/child-a`;
    const pending = addOperationMessage([], item);
    expect(addOperationMessage(pending, item)).toBe(pending);
    expect(operationMessageDetails(item)).toMatchObject({
      title: `${label} creation requested`,
      href: parentHref,
    });
    const [ready] = settleOperationMessage(pending, item.key, "succeeded");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: `${label} provisioned`, href: childHref, actionLabel,
    });
    const [failed] = settleOperationMessage(pending, item.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: `${label} creation failed`, href: childHref, actionLabel,
    });
    const [unverified] = settleOperationMessage(pending, item.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({
      title: `${label} creation not verified`, href: parentHref, actionLabel: "View load balancer",
    });
  });

  it.each([
    ["octavia-member-create", "Pool member", "member-child-a", "members", "View member"],
    ["octavia-health-monitor-create", "Health monitor", "health-monitor", "health-monitor", "View health monitor"],
  ] as const)("links %s outcomes to the relevant section of the exact pool", (kind, label, exact, fallback, actionLabel) => {
    const item = createOperationMessage({
      kind,
      loadBalancerId: "parent-a",
      poolId: "pool-a",
      resourceId: "child-a",
      scope: baseScope,
      name: "component-a",
    }, 0, 1);
    const href = "/networking/load-balancers/parent-a/pools/pool-a";
    expect(operationMessageDetails(item)).toMatchObject({ title: `${label} creation requested`, href: `${href}#${fallback}` });
    for (const [state, title] of [
      ["succeeded", `${label} provisioned`],
      ["failed", `${label} creation failed`],
    ] as const) {
      const [settled] = settleOperationMessage([item], item.key, state);
      expect(operationMessageDetails(settled)).toMatchObject({ title, href: `${href}#${exact}`, actionLabel });
    }
    const [unverified] = settleOperationMessage([item], item.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({ title: `${label} creation not verified`, href: `${href}#${fallback}` });
  });

  it.each([
    [{ kind: "octavia-l7-policy-create" }, "Routing policy", "l7-policy-child-a", "l7-policies", "View policy"],
    [{ kind: "octavia-l7-rule-create", policyId: "policy-a" }, "Routing rule", "l7-rule-child-a", "l7-policy-policy-a", "View rule"],
  ] as const)("links L7 provisioning outcomes to the relevant listener anchor", (target, label, exact, fallback, actionLabel) => {
    const item = createOperationMessage({
      ...target,
      loadBalancerId: "parent-a",
      listenerId: "listener-a",
      resourceId: "child-a",
      scope: baseScope,
      name: "QA policy",
    }, 0, 1);
    const href = "/networking/load-balancers/parent-a/listeners/listener-a";
    expect(operationMessageDetails(item)).toMatchObject({ title: `${label} creation requested`, href: `${href}#${fallback}` });
    for (const [state, title] of [
      ["succeeded", `${label} provisioned`],
      ["failed", `${label} creation failed`],
    ] as const) {
      const [settled] = settleOperationMessage([item], item.key, state);
      expect(operationMessageDetails(settled)).toMatchObject({ title, href: `${href}#${exact}`, actionLabel });
    }
    const [unverified] = settleOperationMessage([item], item.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({ title: `${label} creation not verified`, href: `${href}#${fallback}` });
  });

  it("keeps a volume and an instance with the same ID as separate operations", () => {
    const instance = launch("id-a");
    const target = { ...instance, kind: "volume-create" as const };
    const volume = { ...target, key: operationKey(target) };
    const history = addOperationMessage([instance], volume);
    expect(history).toHaveLength(2);
    const resolved = settleOperationMessage(history, volume.key, "succeeded");
    expect(resolved.map(({ state }) => state)).toEqual([
      "succeeded",
      "pending",
    ]);
    expect(operationMessageDetails(resolved[0])).toEqual({
      title: "Volume ready",
      serviceName: "Block Storage",
      href: "/compute/volumes/id-a",
      actionLabel: "View volume",
    });
    expect(
      operationMessageDetails({ ...volume, state: "failed" }),
    ).toMatchObject({
      title: "Volume creation failed",
      href: "/compute/volumes/id-a",
    });
    expect(
      operationMessageDetails({ ...instance, state: "failed" }),
    ).toMatchObject({
      title: "Instance launch failed",
      href: `/compute/instances/id-a/action-log?${baseScopeQuery}`,
      actionLabel: "View activity",
    });
  });

  it.each([
    ["volume-snapshot-create", "Volume", "/compute/snapshots", "/compute/volumes", "View volume"],
    ["share-snapshot-create", "Share", "/shared-file-systems/snapshots", "/shared-file-systems/shares", "View share"],
  ] as const)("keeps one %s outcome and uses the source link when unverified", (kind, label, snapshots, sources, sourceLabel) => {
    const item = createOperationMessage({
      kind,
      resourceId: "snapshot-a",
      sourceId: "source-a",
      scope: baseScope,
      name: "Snapshot A",
      requestId: "req-create",
    }, 0, 1);
    const pending = addOperationMessage([], item);
    expect(addOperationMessage(pending, item)).toBe(pending);
    expect(operationMessageDetails(item).title).toBe(`${label} snapshot creation requested`);

    const [ready] = settleOperationMessage(pending, item.key, "succeeded");
    expect(ready.requestId).toBe("req-create");
    expect(operationMessageDetails(ready)).toMatchObject({
      title: `${label} snapshot ready`,
      href: `${snapshots}/snapshot-a`,
      actionLabel: "View snapshot",
    });
    const [failed] = settleOperationMessage(pending, item.key, "failed");
    expect(operationMessageDetails(failed)).toMatchObject({
      title: `${label} snapshot creation failed`,
      href: `${snapshots}/snapshot-a`,
    });
    const [unverified] = settleOperationMessage(pending, item.key, "unverified");
    expect(operationMessageDetails(unverified)).toMatchObject({
      title: `${label} snapshot creation not verified`,
      href: `${sources}/source-a`,
      actionLabel: sourceLabel,
    });
  });

  it("reports load balancer provisioning separately from other operations", () => {
    const instance = launch("id-a");
    const request = { ...instance, kind: "load-balancer-create" as const };
    const loadBalancer = { ...request, key: operationKey(request) };
    const history = addOperationMessage([instance], loadBalancer);
    const completed = settleOperationMessage(
      history,
      loadBalancer.key,
      "succeeded",
    );
    expect(completed.map(({ state }) => state)).toEqual([
      "succeeded",
      "pending",
    ]);
    expect(operationMessageDetails(completed[0])).toEqual({
      title: "Load balancer provisioned",
      serviceName: "Load Balancing",
      href: "/networking/load-balancers/id-a",
      actionLabel: "View load balancer",
    });
    expect(
      operationMessageDetails({ ...loadBalancer, state: "failed" }).title,
    ).toBe("Load balancer creation failed");
  });

  it("bounds completed history without dropping pending operations", () => {
    const pending = launch("pending");
    const completed = Array.from(
      { length: 60 },
      (_, index): OperationMessage => ({
        ...launch(String(index)),
        state: "succeeded",
      }),
    );
    const item = launch("id-a");
    const next = settleOperationMessage(
      [item, pending, ...completed],
      item.key,
      "unverified",
    );
    expect(next[0]).toMatchObject({ state: "unverified", unread: true });
    expect(next).toContain(pending);
    expect(next).toHaveLength(51);
  });

  it("links a DNS zone result to the owned zone details", () => {
    const zone = { ...launch("zone-id"), kind: "dns-zone-create" as const };
    expect(operationMessageDetails({ ...zone, state: "succeeded" })).toEqual({
      title: "DNS zone created",
      serviceName: "DNS",
      href: "/dns/zones/zone-id",
      actionLabel: "View zone",
    });
    expect(operationMessageDetails({ ...zone, state: "failed" }).title).toBe(
      "DNS zone creation failed",
    );
  });

  it("acknowledges a bucket creation without pending status and keeps re-creations distinct", () => {
    const request = {
      kind: "s3-bucket-create" as const,
      resourceId: "test-bucket",
      name: "test-bucket",
      scope: baseScope,
    };
    const created = createOperationMessage(request, 5, 1);
    const recreated = createOperationMessage(request, 5, 2);
    const messages = addOperationMessage([created], recreated);
    expect(messages).toEqual([recreated, created]);
    expect(addOperationMessage(messages, created)).toBe(messages);
    expect(
      messagesForScope(messages, { ...baseScope, projectId: "project-b" }),
    ).toEqual([]);
    expect(created).toMatchObject({ state: "succeeded", unread: true });
    expect(operationMessageDetails(created)).toEqual({
      title: "Bucket created",
      serviceName: "Object Storage",
      href: "/object-storage/buckets/test-bucket",
      actionLabel: "View bucket",
    });
  });

  it("bounds immediate acknowledgements without dropping observed operations", () => {
    const pending = launch("pending");
    const request = {
      kind: "s3-bucket-create" as const,
      resourceId: "test-bucket",
      name: "test-bucket",
      scope: baseScope,
    };
    const history = Array.from({ length: 60 }).reduce<OperationMessage[]>(
      (messages, _, index) =>
        addOperationMessage(
          messages,
          createOperationMessage(request, index, index),
        ),
      [pending],
    );
    expect(history).toHaveLength(51);
    expect(history[0].acceptedAt).toBe(59);
    expect(history).toContain(pending);
  });

  it("deduplicates observed operations even when registrations use different sequence numbers", () => {
    const request = launch("observed-instance");
    const registered = createOperationMessage(request, 5, 1);
    const duplicate = createOperationMessage(request, 6, 2);
    expect(addOperationMessage([registered], duplicate)).toEqual([registered]);
    expect(registered).toMatchObject({ state: "pending", unread: false });
  });

  it("acknowledges Glance upload completion without polling", () => {
    const image = createOperationMessage(
      {
        kind: "glance-image-upload",
        resourceId: "image-id",
        name: "CirrOS",
        scope: baseScope,
      },
      0,
      1,
    );
    expect(image).toMatchObject({ state: "succeeded", unread: true });
    expect(operationMessageDetails(image)).toMatchObject({
      title: "Image uploaded",
      href: "/compute/images/image-id",
      actionLabel: "View image",
    });
  });

  it("tracks a share through provisioning and links the outcome to the share", () => {
    const share = createOperationMessage(
      {
        kind: "manila-share-create",
        resourceId: "share-id",
        name: "Team files",
        scope: baseScope,
      },
      0,
      1,
    );
    expect(share).toMatchObject({ state: "pending", unread: false });
    expect(operationMessageDetails(share).title).toBe(
      "Share creation requested",
    );
    const [ready] = settleOperationMessage([share], share.key, "succeeded");
    expect(operationMessageDetails(ready)).toEqual({
      title: "Share ready",
      serviceName: "Shared File System",
      href: "/shared-file-systems/shares/share-id",
      actionLabel: "View share",
    });
    expect(operationMessageDetails({ ...share, state: "failed" }).title).toBe(
      "Share creation failed",
    );
  });
});
