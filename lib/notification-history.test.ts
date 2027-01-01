import { describe, expect, it } from "vitest";
import {
  filterNotificationHistory,
  notificationEntryParam,
  notificationHistoryRows,
  notificationPreviewAction,
  type NotificationHistoryRow,
} from "./notification-history";
import {
  addOperationMessage,
  createOperationMessage,
  settleOperationMessage,
  updateOperationBatch,
  type OperationMessage,
} from "./operation-messages";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const launch = createOperationMessage({
  kind: "instance-launch", scope, resourceId: "vm-a", name: "QA worker", requestId: "req-launch-abc",
}, 1_000, 1);
const volume = createOperationMessage({
  kind: "volume-create", scope, resourceId: "volume-a", name: "QA disk",
}, 2_000, 2);
const [failed] = settleOperationMessage([launch], launch.key, {
  state: "failed", reason: "nova-no-valid-host",
}, 3_000);
const [ready] = settleOperationMessage([volume], volume.key, "succeeded", 4_000);
const waiting = createOperationMessage({
  kind: "load-balancer-create", scope, resourceId: "lb-a", name: "Front door",
}, 5_000, 3);
const dismissed: OperationMessage = { ...failed, dismissed: true, unread: false };
const defaults = { query: "", service: "", outcome: "", includeDismissed: false };
const deletion = createOperationMessage({
  kind: "volume-delete", scope, resourceId: volume.resourceId, name: volume.name,
}, 6_000, 4);

function keys(rows: NotificationHistoryRow[]) {
  return rows.map(({ message }) => message.key);
}

describe("notification history view", () => {
  it.each([
    ["volume-delete-batch", "failed", "/compute/volumes", "View volumes"],
    ["volume-snapshot-delete-batch", "unverified", "/compute/snapshots", "View snapshots"],
  ] as const)("opens the exact %s history entry for %s previews", (kind, outcome, href, actionLabel) => {
    const target = { id: volume.resourceId };
    const batch = createOperationMessage(
      kind === "volume-delete-batch"
        ? { ...volume, kind, targets: [target] }
        : { ...volume, kind, targets: [{ ...target, sourceId: "source-volume" }] },
      3_000, 3,
    );
    const [row] = notificationHistoryRows([{ ...batch, state: outcome }]);
    const action = notificationPreviewAction(row);
    const url = new URL(action.href, "https://sunrise.test");
    expect(action.actionLabel).toBe("View deletion details");
    expect(url.pathname).toBe("/notifications");
    expect(url.searchParams.get(notificationEntryParam)).toBe(batch.key);
    expect(row.details).toMatchObject({ href, actionLabel });
    for (const state of ["pending", "succeeded"] as const) {
      const [other] = notificationHistoryRows([{ ...batch, state }]);
      expect(notificationPreviewAction(other)).toMatchObject({ href, actionLabel });
    }
  });

  it("can find a Cinder deletion batch by its tracked resource or request ID", () => {
    const id = "2de94315-4fb9-4c3b-ba79-a397035fe142";
    const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
    for (const kind of ["volume-delete-batch", "volume-snapshot-delete-batch"] as const) {
      const batch = createOperationMessage(
        kind === "volume-delete-batch"
          ? { ...volume, kind, targets: [{ id, requestId }] }
          : { ...volume, kind, targets: [{ id, sourceId: volume.resourceId, requestId }] },
        3_000, 3,
      );
      const rows = notificationHistoryRows([batch, volume]);
      for (const query of [id, requestId.toUpperCase()]) {
        expect(keys(filterNotificationHistory(rows, { ...defaults, query }))).toEqual([batch.key]);
      }
    }
  });

  it("preserves the service diagnostic when the affected volume is deleted", () => {
    const resourceId = "2de94315-4fb9-4c3b-ba79-a397035fe142";
    const requestId = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
    const creating = createOperationMessage({ ...volume, resourceId, requestId }, 2_000, 1);
    const [failure] = settleOperationMessage([creating], creating.key, "failed", 3_000);
    const removal = createOperationMessage({ ...deletion, resourceId }, 4_000, 2);
    const history = settleOperationMessage([failure, removal], removal.key, "succeeded", 5_000);
    const details = notificationHistoryRows(history).find(({ message }) => message.key === failure.key)?.details;
    expect(details).toMatchObject({
      actionLabel: "View deletion",
      deletedResource: { label: "Resource deleted" },
      diagnostic: {
        href: `/compute/volumes/messages?q=${requestId}`,
        actionLabel: "View service messages",
      },
    });
    expect(new URL(details!.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(removal.key);
  });

  it("tracks repeat extensions separately and sends older volume links to the confirmed deletion", () => {
    const request = { kind: "volume-extend", scope, resourceId: volume.resourceId, name: volume.name, previousSize: 1, size: 2 } as const;
    const first = createOperationMessage({ ...request, requestId: "req-extend-a" }, 2_000, 1);
    const retry = createOperationMessage({ ...request, requestId: "req-extend-b" }, 3_000, 2);
    const history = addOperationMessage([first], retry);
    expect(history[1]).toMatchObject({ state: "unverified", unread: false });
    const extended = settleOperationMessage(history, retry.key, "succeeded", 4_000);
    expect(notificationHistoryRows(extended)[0].details).toMatchObject({
      title: "Volume extended", reason: "Capacity: 2 GiB", href: "/compute/volumes/volume-a",
    });
    const removed = settleOperationMessage([deletion, ...extended], deletion.key, "succeeded", 7_000);
    const old = notificationHistoryRows(removed)[1];
    expect(old.message).toMatchObject({ state: "succeeded", completedAt: 4_000 });
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    expect(notificationHistoryRows(removed.slice(1))[0].details.href).toBe("/compute/volumes");
  });
  it("uses the existing messages, exact links and display-safe outcome reason", () => {
    const [item] = notificationHistoryRows([failed]);
    expect(item.message).toBe(failed);
    expect(item.details).toMatchObject({
      serviceName: "Compute",
      title: "Instance launch failed",
      reason: "No suitable compute host was available.",
      href: "/compute/instances/vm-a/action-log?project=project-a&region=RegionOne",
      actionLabel: "View activity",
    });
    expect(item.message.completedAt).toBe(3_000);
  });

  it.each([
    ["  fAILED    Worker ", failed.key],
    ["QA   STORAGE disk", ready.key],
    ["launch-abc compute", failed.key],
    ["VM-A suitable host", failed.key],
    ["front in progress", waiting.key],
    ["nothing matches", undefined],
  ])("matches all case-insensitive terms in %j across the displayed event and receipt IDs", (query, expected) => {
    const rows = notificationHistoryRows([waiting, ready, failed]);
    expect(keys(filterNotificationHistory(rows, { ...defaults, query }))).toEqual(expected ? [expected] : []);
  });

  it("intersects free text, service and outcome while preserving the original order", () => {
    const rows = notificationHistoryRows([waiting, ready, failed]);
    expect(keys(filterNotificationHistory(rows, { ...defaults, query: "qa" }))).toEqual([ready.key, failed.key]);
    expect(keys(filterNotificationHistory(rows, {
      ...defaults, query: "qa", outcome: "failed", service: "Compute",
    }))).toEqual([failed.key]);
    expect(filterNotificationHistory(rows, {
      ...defaults, query: "qa", outcome: "failed", service: "Block Storage",
    })).toEqual([]);
  });

  it("only includes dismissed results when explicitly requested and preserves their outcomes", () => {
    const rows = notificationHistoryRows([waiting, ready, dismissed]);
    expect(keys(filterNotificationHistory(rows, defaults))).toEqual([waiting.key, ready.key]);
    const [restored] = filterNotificationHistory(rows, {
      ...defaults, includeDismissed: true, outcome: "failed",
    });
    expect(restored.message).toMatchObject({ dismissed: true, state: "failed" });
    expect(restored.details.href).toBe("/compute/instances/vm-a/action-log?project=project-a&region=RegionOne");
  });

  it("preserves the original notification and links to the exact confirmed deletion in history", () => {
    const [deleted, old] = settleOperationMessage([ready, deletion], deletion.key, "succeeded", 7_000);
    const rows = notificationHistoryRows([old, deleted]);
    expect(rows[0].message).toMatchObject({ name: ready.name, state: "succeeded", completedAt: 4_000 });
    expect(rows[0].details).toMatchObject({ title: "Volume ready", deletedResource: { label: "Resource deleted" }, actionLabel: "View deletion" });
    const url = new URL(rows[0].details.href, "https://sunrise.test");
    expect(url.pathname).toBe("/notifications");
    expect(url.searchParams.get(notificationEntryParam)).toBe(deleted.key);
    expect(keys(filterNotificationHistory(rows, { ...defaults, query: "resource deleted" }))).toEqual([ready.key]);
  });

  it("keeps a recycled share's links through restore and retires them only after permanent deletion", () => {
    const request = { name: "QA share", scope, resourceId: "share-a" };
    const activeHref = "/shared-file-systems/shares/share-a";
    const creation = createOperationMessage({ ...request, kind: "manila-share-create" }, 1_000, 1);
    const [ready] = settleOperationMessage([creation], creation.key, "succeeded", 2_000);
    const recycle = createOperationMessage({
      ...request, kind: "share-recycle-change", action: "recycle", requestId: "req-recycle",
    }, 3_000, 2);
    const restore = createOperationMessage({
      ...request, kind: "share-recycle-change", action: "restore", requestId: "req-restore",
    }, 5_000, 3);
    expect(restore.key).not.toBe(recycle.key);
    const [pending] = notificationHistoryRows([recycle]);
    expect(pending.details).toMatchObject({ title: "Share recycle requested", href: "/shared-file-systems/shares/recycle-bin" });
    const [moved] = settleOperationMessage([recycle], recycle.key, "succeeded", 4_000);
    const afterRestore = settleOperationMessage(addOperationMessage([moved, ready], restore), restore.key, "succeeded", 6_000);
    for (const row of notificationHistoryRows(afterRestore)) {
      expect(row.details.href).toBe(activeHref);
      expect(row.details).not.toHaveProperty("deletedResource");
    }

    const permanent = createOperationMessage({ ...request, kind: "share-delete" }, 7_000, 4);
    const observed = settleOperationMessage([permanent, ...afterRestore], permanent.key, "succeeded", 8_000);
    for (const row of notificationHistoryRows(observed).slice(1)) {
      expect(row.details).toMatchObject({ actionLabel: "View deletion", deletedResource: { label: "Share removed" } });
      expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(permanent.key);
    }
    expect(notificationHistoryRows(observed.slice(1))[0].details.href).toBe("/shared-file-systems/shares");
  });

  it("silently supersedes only an older pending recycle change for the same share and scope", () => {
    const request = { name: "QA share", scope, resourceId: "share-a", kind: "share-recycle-change" } as const;
    const first = createOperationMessage({ ...request, action: "recycle" }, 1_000, 1);
    const otherScope = createOperationMessage({
      ...request, scope: { ...scope, projectId: "project-b" }, action: "recycle",
    }, 1_000, 2);
    const otherShare = createOperationMessage({ ...request, resourceId: "share-b", action: "recycle" }, 1_000, 3);
    const restored = createOperationMessage({ ...request, action: "restore" }, 2_000, 4);
    const observed = addOperationMessage([first, otherScope, otherShare], restored);
    expect(observed[0].state).toBe("pending");
    expect(observed[1]).toMatchObject({ state: "unverified", completedAt: 2_000, unread: false });
    expect(observed.slice(2)).toEqual([otherScope, otherShare]);
    expect(settleOperationMessage(observed, first.key, "succeeded", 3_000)).toBe(observed);
  });

  it("only replaces cluster and node-group links after confirmed removal of the exact scoped parent", () => {
    const target = { scope, name: "QA cluster", resourceId: "cluster-a" };
    const deletion = createOperationMessage({ ...target, kind: "magnum-cluster-delete", canVerifyFailure: true }, 5_000, 1);
    const cluster = createOperationMessage({ ...target, kind: "magnum-cluster-create", timeoutMinutes: 60 }, 1_000, 2);
    const child = createOperationMessage({
      ...target, kind: "magnum-node-group-create", resourceId: "worker-a", clusterId: target.resourceId,
    }, 3_000, 3);
    const [ready] = settleOperationMessage([cluster], cluster.key, "succeeded", 2_000);
    const [created] = settleOperationMessage([child], child.key, "succeeded", 4_000);
    const sibling = {
      ...created, key: "sibling", clusterId: "cluster-b",
    };
    const otherScope = { ...created, key: "other-scope", scope: { ...scope, regionId: "RegionTwo" } };
    const waiting = { ...child, key: "waiting", resourceId: "worker-b" };
    const previous = [ready, created, sibling, otherScope, waiting];
    const history = addOperationMessage(previous, deletion);
    expect(notificationHistoryRows(history)[1].details.href).toBe("/kubernetes/clusters/cluster-a/overview");
    const failed = settleOperationMessage(history, deletion.key, "failed", 6_000);
    expect(notificationHistoryRows(failed)[0].details).toMatchObject({
      title: "Cluster deletion failed", href: "/kubernetes/clusters/cluster-a/overview",
    });
    expect(failed.slice(1)).toEqual(previous);

    const confirmed = settleOperationMessage(history, deletion.key, "succeeded", 6_000);
    const [deleted, oldCluster, oldChild, otherParent, otherRegion, unfinished] = notificationHistoryRows(confirmed);
    expect(deleted.details).toMatchObject({ title: "Cluster deleted", href: "/kubernetes/clusters" });
    for (const old of [oldCluster, oldChild]) {
      expect(old.details.deletedResource?.label).toBe("Cluster removed");
      expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
      expect(old.message.state).toBe("succeeded");
    }
    expect(oldChild.message.completedAt).toBe(4_000);
    expect(otherParent.details.href).toBe("/kubernetes/clusters/cluster-b/node-groups/worker-a");
    expect(otherRegion.details.href).toBe("/kubernetes/clusters/cluster-a/node-groups/worker-a");
    expect(unfinished.message).toMatchObject({ state: "unverified", unread: false });
    expect(notificationHistoryRows(confirmed.slice(1))[2].details.href).toBe(otherParent.details.href);
    expect(notificationHistoryRows(confirmed.slice(1))[1].details.href).toBe("/kubernetes/clusters");
  });

  it("stops an older pending deletion when the same cluster is retried", () => {
    const target = { scope, name: "QA cluster", resourceId: "cluster-a", kind: "magnum-cluster-delete" } as const;
    const first = createOperationMessage({ ...target, canVerifyFailure: true, requestId: "req-first" }, 1_000, 1);
    const retry = createOperationMessage({ ...target, canVerifyFailure: false, requestId: "req-retry" }, 2_000, 2);
    const history = addOperationMessage([first], retry);
    expect(history[0]).toBe(retry);
    expect(history[1]).toMatchObject({ key: first.key, state: "unverified", unread: false });
    expect(settleOperationMessage(history, first.key, "failed", 3_000)).toBe(history);
  });

  it("retargets only the deleted node group's history and gives a later parent deletion precedence", () => {
    const target = { scope, name: "QA workers", resourceId: "workers-a", clusterId: "cluster-a" };
    const pending = createOperationMessage({ ...target, kind: "magnum-node-group-create" }, 1_000, 1);
    const [ready] = settleOperationMessage([pending], pending.key, "succeeded", 2_000);
    const sameName = { ...ready, key: "replacement", resourceId: "workers-b" };
    const otherParent = { ...ready, key: "other-parent", clusterId: "cluster-b" };
    const otherScope = { ...ready, key: "other-scope", scope: { ...scope, projectId: "project-b" } };
    const childDelete = createOperationMessage({
      ...target, kind: "magnum-node-group-delete", requestId: "req-node-group", canVerifyFailure: true,
    }, 3_000, 2);
    const before = [childDelete, ready, sameName, otherParent, otherScope];
    const failed = settleOperationMessage(before, childDelete.key, "failed", 4_000);
    expect(notificationHistoryRows(failed)[0].details.href).toBe("/kubernetes/clusters/cluster-a/node-groups/workers-a");
    expect(failed.slice(1)).toEqual(before.slice(1));
    const after = settleOperationMessage(before, childDelete.key, "succeeded", 4_000);
    const [receipt, old, sibling, foreignParent, foreignScope] = notificationHistoryRows(after);
    expect(receipt.details).toMatchObject({
      title: "Node group deleted", href: "/kubernetes/clusters/cluster-a/node-groups",
    });
    expect(old.message).toMatchObject({ state: "succeeded", completedAt: 2_000 });
    expect(old.details.deletedResource?.label).toBe("Node group removed");
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(childDelete.key);
    expect(notificationHistoryRows(after.slice(1))[0].details.href).toBe("/kubernetes/clusters/cluster-a/node-groups");
    expect(sibling.details.href).toBe("/kubernetes/clusters/cluster-a/node-groups/workers-b");
    expect(foreignParent.details.href).toBe("/kubernetes/clusters/cluster-b/node-groups/workers-a");
    expect(foreignScope.details.href).toBe("/kubernetes/clusters/cluster-a/node-groups/workers-a");

    const parentDelete = createOperationMessage({
      scope, name: "QA cluster", kind: "magnum-cluster-delete", resourceId: target.clusterId, canVerifyFailure: true,
    }, 5_000, 3);
    const removed = settleOperationMessage([parentDelete, ...after], parentDelete.key, "succeeded", 6_000);
    for (const row of notificationHistoryRows(removed).slice(1, 4)) {
      expect(row.details.deletedResource?.label).toBe("Cluster removed");
      expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(parentDelete.key);
    }
    expect(notificationHistoryRows(removed.slice(1))[1].details.href).toBe("/kubernetes/clusters");
  });

  it("silently retires the pending child operation when its parent is confirmed deleted", () => {
    const target = { scope, name: "QA workers", resourceId: "workers-a", clusterId: "cluster-a" };
    const child = createOperationMessage({ ...target, kind: "magnum-node-group-delete", canVerifyFailure: true }, 1_000, 1);
    const otherParent = createOperationMessage({
      ...target, clusterId: "cluster-b", kind: "magnum-node-group-delete", canVerifyFailure: true,
    }, 1_000, 1);
    expect(otherParent.key).not.toBe(child.key);
    expect(addOperationMessage([child], otherParent)[1]).toBe(child);
    const parent = createOperationMessage({
      ...target, resourceId: target.clusterId, kind: "magnum-cluster-delete", canVerifyFailure: true,
    }, 2_000, 2);
    const settled = settleOperationMessage([parent, child, otherParent], parent.key, "succeeded", 3_000);
    expect(settled[1]).toMatchObject({ state: "unverified", unread: false });
    expect(settled[2]).toBe(otherParent);
  });

  it("only supersedes pending upgrades on the same cluster and keeps completed results after removal", () => {
    const target = { scope, name: "QA cluster", resourceId: "cluster-a", kind: "magnum-cluster-upgrade" } as const;
    const first = createOperationMessage({
      ...target, previousTemplateId: "template-a", targetTemplateId: "template-b", requestId: "req-first",
    }, 1_000, 1);
    const foreign = createOperationMessage({
      ...target, scope: { ...scope, projectId: "project-b" },
      previousTemplateId: "template-a", targetTemplateId: "template-b",
    }, 1_000, 2);
    const second = createOperationMessage({
      ...target, previousTemplateId: "template-a", targetTemplateId: "template-c", requestId: "req-second",
    }, 2_000, 3);
    const history = addOperationMessage([first, foreign], second);
    expect(history[1]).toMatchObject({ key: first.key, unread: false, state: "unverified" });
    expect(history[2]).toBe(foreign);
    expect(settleOperationMessage(history, first.key, "succeeded", 3_000)).toBe(history);
    const checked = settleOperationMessage(history, second.key, "succeeded", 4_000);
    expect(notificationHistoryRows(checked)[0].details).toMatchObject({
      title: "Cluster upgraded", href: "/kubernetes/clusters/cluster-a/overview",
    });

    const deletion = createOperationMessage({
      scope, name: target.name, resourceId: target.resourceId, kind: "magnum-cluster-delete", canVerifyFailure: true,
    }, 5_000, 4);
    const removed = settleOperationMessage([deletion, ...checked], deletion.key, "succeeded", 6_000);
    const [, upgrade] = notificationHistoryRows(removed);
    expect(upgrade.message).toMatchObject({ state: "succeeded", completedAt: 4_000 });
    expect(upgrade.details.deletedResource?.label).toBe("Cluster removed");
    expect(new URL(upgrade.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
  });

  it("isolates pending resizes by parent and retargets completed links after confirmed removal", () => {
    const target = { scope, name: "QA worker", resourceId: "worker-a", clusterId: "cluster-a" };
    const resize = { ...target, kind: "magnum-node-group-resize", previousNodeCount: 2, canVerifyFailure: true } as const;
    const first = createOperationMessage({ ...resize, nodeCount: 3 }, 1_000, 1);
    const otherParent = createOperationMessage({ ...resize, clusterId: "cluster-b", nodeCount: 3 }, 1_000, 1);
    const second = createOperationMessage({ ...resize, nodeCount: 4 }, 2_000, 2);
    const history = addOperationMessage([first, otherParent], second);
    expect(history[1]).toMatchObject({ state: "unverified", unread: false });
    expect(history[2]).toBe(otherParent);
    const settled = settleOperationMessage(history, second.key, "succeeded", 3_000);
    expect(notificationHistoryRows(settled)[0].details).toMatchObject({
      title: "Node group resized", href: "/kubernetes/clusters/cluster-a/node-groups/worker-a",
    });

    const deletion = createOperationMessage({ ...target, kind: "magnum-node-group-delete", canVerifyFailure: true }, 4_000, 3);
    const deleted = settleOperationMessage([deletion, ...settled], deletion.key, "succeeded", 5_000);
    const [receipt, old] = notificationHistoryRows(deleted);
    expect(old.message).toMatchObject({ state: "succeeded", completedAt: 3_000 });
    expect(old.details.deletedResource?.label).toBe("Node group removed");
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(receipt.message.key);
    expect(notificationHistoryRows(deleted.slice(1))[0].details.href).toBe("/kubernetes/clusters/cluster-a/node-groups");
    expect(deleted.at(-1)).toBe(otherParent);
  });

  it("keeps bounds edits separate from resizes, and only retargets the matching group", () => {
    const target = { scope, name: "QA worker", resourceId: "worker-a", clusterId: "cluster-a" };
    const request = { ...target, kind: "magnum-node-group-bounds", minNodeCount: 0 } as const;
    const first = createOperationMessage({ ...request, maxNodeCount: 3 }, 1_000, 1);
    const otherParent = createOperationMessage({ ...request, clusterId: "cluster-b", maxNodeCount: 3 }, 1_000, 1);
    const resize = createOperationMessage({
      ...target, kind: "magnum-node-group-resize", nodeCount: 2, previousNodeCount: 1, canVerifyFailure: true,
    }, 1_000, 2);
    const second = createOperationMessage({ ...request, maxNodeCount: 5 }, 2_000, 3);
    const history = addOperationMessage([first, otherParent, resize], second);
    expect(history[1]).toMatchObject({ key: first.key, state: "unverified", unread: false });
    expect(history.slice(2)).toEqual([otherParent, resize]);
    const settled = settleOperationMessage(history, second.key, "succeeded", 3_000);
    expect(notificationHistoryRows(settled)[0].details).toMatchObject({
      title: "Node group limits saved", href: "/kubernetes/clusters/cluster-a/node-groups/worker-a",
    });
    const removal = createOperationMessage({
      ...target, kind: "magnum-node-group-delete", canVerifyFailure: true,
    }, 4_000, 4);
    const removed = settleOperationMessage([removal, ...settled], removal.key, "succeeded", 5_000);
    const [receipt, old] = notificationHistoryRows(removed);
    expect(old.message).toMatchObject({ state: "succeeded", completedAt: 3_000 });
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(receipt.message.key);
    expect(notificationHistoryRows(removed.slice(1))[0].details.href).toBe("/kubernetes/clusters/cluster-a/node-groups");
    expect(removed.find(({ key }) => key === otherParent.key)).toBe(otherParent);
  });

  it("falls back to the volume list when the deletion is dismissed or unavailable", () => {
    const [deleted, old] = settleOperationMessage([ready, deletion], deletion.key, "succeeded", 7_000);
    const wrongScope = createOperationMessage({ ...deletion, scope: { ...scope, regionId: "RegionTwo" } }, 6_000, 4);
    const [other] = settleOperationMessage([wrongScope], wrongScope.key, "succeeded", 7_000);
    for (const history of [[old, { ...deleted, dismissed: true }], [old, other], [old]]) {
      expect(notificationHistoryRows(history)[0].details).toMatchObject({
        deletedResource: { label: "Resource deleted" }, href: "/compute/volumes", actionLabel: "View volumes",
      });
    }
  });

  it("retargets only the exact Magnum template and preserves its create and edit outcomes", () => {
    const target = { scope, name: "Template A", resourceId: "template-a" };
    const created = createOperationMessage({ ...target, kind: "magnum-template-create" }, 1_000, 1);
    const edited = createOperationMessage({ ...target, name: "Renamed", kind: "magnum-template-update" }, 2_000, 2);
    const deleted = createOperationMessage({ ...edited, kind: "magnum-template-delete" }, 3_000, 3);
    const recreated = createOperationMessage({ ...target, resourceId: "template-b", kind: "magnum-template-create" }, 4_000, 4);
    const otherScope = createOperationMessage({ ...target, scope: { ...scope, projectId: "project-b" }, kind: "magnum-template-create" }, 1_000, 5);
    const upgraded = createOperationMessage({
      ...target, resourceId: "cluster-a", kind: "magnum-cluster-upgrade",
      previousTemplateId: "prior-template", targetTemplateId: target.resourceId,
    }, 1_000, 6);
    const [completedUpgrade] = settleOperationMessage([upgraded], upgraded.key, "succeeded", 2_000);

    expect(notificationHistoryRows([created, edited]).map(({ details }) => details.href))
      .toEqual(["/kubernetes/templates/template-a", "/kubernetes/templates/template-a"]);
    const history = addOperationMessage([created, edited, recreated, otherScope, completedUpgrade], deleted);
    const [receipt, oldCreate, oldEdit, replacement, foreign, cluster] = notificationHistoryRows(history);
    expect(receipt.details).toMatchObject({ title: "Cluster template deleted", href: "/kubernetes/templates" });
    for (const [row, original] of [[oldCreate, created], [oldEdit, edited]] as const) {
      expect(row.message).toMatchObject({ state: "succeeded", completedAt: original.completedAt, name: original.name });
      expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deleted.key);
    }
    expect(replacement.details.href).toBe("/kubernetes/templates/template-b");
    expect(foreign.details.href).toBe("/kubernetes/templates/template-a");
    expect(cluster.details.href).toBe("/kubernetes/clusters/cluster-a/overview");
    expect(notificationHistoryRows([{ ...receipt.message, dismissed: true }, oldEdit.message])[1].details)
      .toMatchObject({ href: "/kubernetes/templates", deletedResource: { label: "Template removed" } });
  });

  it("points a confirmed deletion to its batch even when another volume is still pending", () => {
    const batch = createOperationMessage({
      kind: "volume-delete-batch", scope, resourceId: "batch-a", name: "Bulk volume deletion",
      targets: [{ id: ready.resourceId }, { id: "another-volume" }],
    }, 6_000, 1);
    const history = updateOperationBatch([batch, ready], batch.key, [{ id: ready.resourceId, outcome: "succeeded" }], 7_000);
    const [, old] = notificationHistoryRows(history);
    expect(old.details).toMatchObject({ title: "Volume ready", deletedResource: { label: "Resource deleted" }, actionLabel: "View deletion" });
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(batch.key);
  });

  it("links only a confirmed snapshot from a mixed batch to the exact deletion notification", () => {
    const sourceId = "volume-a";
    const [first, second] = ["snapshot-a", "snapshot-b"].map((resourceId) => {
      const create = createOperationMessage({ kind: "volume-snapshot-create", scope, resourceId, sourceId, name: "Snapshot" }, 1_000, 1);
      return settleOperationMessage([create], create.key, "succeeded", 2_000)[0];
    });
    const batch = createOperationMessage({ kind: "volume-snapshot-delete-batch", scope, resourceId: "batch", name: "Bulk snapshot deletion",
      targets: [{ id: first.resourceId, sourceId }, { id: second.resourceId, sourceId }],
    }, 3_000, 2);
    const partial = updateOperationBatch([batch, first, second], batch.key, [{ id: first.resourceId, outcome: "succeeded" }], 4_000);
    const rows = notificationHistoryRows(partial);
    const action = rows.find(({ message }) => message.key === first.key)?.details;
    expect(action).toMatchObject({ deletedResource: { label: "Resource deleted" }, actionLabel: "View deletion" });
    expect(new URL(action!.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(batch.key);
    expect(rows.find(({ message }) => message.key === second.key)?.details).toMatchObject({ href: "/compute/snapshots/snapshot-b" });
    const finished = updateOperationBatch(partial, batch.key, [{ id: second.resourceId, outcome: "failed" }], 5_000);
    expect(notificationHistoryRows(finished).find(({ message }) => message.key === first.key)?.details).toEqual(action);
  });

  it("describes Manila snapshot removal without implying physical deletion", () => {
    const request = { scope, resourceId: "snapshot-a", sourceId: "share-a", name: "Share snapshot" };
    const create = createOperationMessage({ ...request, kind: "share-snapshot-create" }, 1_000, 1);
    const deletion = createOperationMessage({ ...request, kind: "share-snapshot-delete" }, 3_000, 2);
    const [ready] = settleOperationMessage([create], create.key, "succeeded", 2_000);
    const [removed, old] = settleOperationMessage([deletion, ready], deletion.key, "succeeded", 4_000);
    const rows = notificationHistoryRows([old, removed]);
    expect(rows[0].details).toMatchObject({
      title: "Share snapshot ready", deletedResource: { label: "Snapshot removed" }, actionLabel: "View deletion",
    });
    expect(keys(filterNotificationHistory([rows[0]], { ...defaults, query: "snapshot removed" }))).toEqual([ready.key]);
    expect(notificationHistoryRows([old, { ...removed, dismissed: true }])[0].details).toMatchObject({
      href: "/shared-file-systems/snapshots", actionLabel: "View snapshots", deletedResource: { label: "Snapshot removed" },
    });
  });

  it("links only stale share details and access rules to the exact confirmed deletion", () => {
    const request = { scope, resourceId: "share-a", name: "Share A" };
    const create = createOperationMessage({ ...request, kind: "manila-share-create" }, 1_000, 1);
    const resize = createOperationMessage({ ...request, kind: "share-resize", direction: "extend", size: 2 }, 1_000, 2);
    const grant = createOperationMessage({
      ...request, kind: "share-access-change", action: "grant", resourceId: "rule-a", shareId: request.resourceId,
    }, 1_000, 3);
    const snapshot = createOperationMessage({
      ...request, kind: "share-snapshot-create", resourceId: "snapshot-a", sourceId: request.resourceId,
    }, 1_000, 4);
    const otherScope = createOperationMessage({ ...request, kind: "manila-share-create", scope: { ...scope, projectId: "project-b" } }, 1_000, 5);
    const deletion = createOperationMessage({ ...request, kind: "share-delete", requestId: "req-delete-share" }, 3_000, 6);
    const completed = [create, resize, grant, snapshot, otherScope]
      .map((item) => settleOperationMessage([item], item.key, "succeeded", 2_000)[0]);
    const [notVerifiedSnapshot] = settleOperationMessage([snapshot], snapshot.key, "unverified", 2_000);
    const initial = [deletion, ...completed, notVerifiedSnapshot];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, deletion.key, outcome, 4_000).slice(1)).toEqual(initial.slice(1));
    }
    const observed = settleOperationMessage(initial, deletion.key, "succeeded", 4_000);
    const [removed, ready, resized, granted, snapshotReady, foreign, snapshotParent] = notificationHistoryRows(observed);
    expect(removed.details).toMatchObject({ title: "Share removed", href: "/shared-file-systems/shares", actionLabel: "View shares" });
    expect(ready.message.completedAt).toBe(2_000);
    for (const entry of [ready, resized, granted, snapshotParent]) {
      expect(entry.details).toMatchObject({ deletedResource: { label: "Share removed" }, actionLabel: "View deletion" });
      expect(new URL(entry.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    }
    expect(snapshotReady.details).toMatchObject({ href: "/shared-file-systems/snapshots/snapshot-a", actionLabel: "View snapshot" });
    expect(foreign.details).toMatchObject({ href: "/shared-file-systems/shares/share-a", actionLabel: "View share" });
    expect(notificationHistoryRows([ready.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
      href: "/shared-file-systems/shares", actionLabel: "View shares",
    });
  });

  it("preserves the instance receipt and follows the exact permanent deletion after a soft or failed attempt", () => {
    const [instance] = settleOperationMessage([launch], launch.key, "succeeded", 3_000);
    const [hard, soft] = ["req-hard-delete", "req-soft-delete"].map((requestId) => createOperationMessage({
      kind: "instance-delete", scope, resourceId: launch.resourceId, name: launch.name, requestId,
    }, 4_000, requestId));
    for (const outcome of ["succeeded", "failed", "unverified"] as const) {
      const observed = settleOperationMessage([soft, instance], soft.key, outcome, 5_000);
      expect(notificationHistoryRows(observed)[1].details).toMatchObject({
        href: "/compute/instances/vm-a/overview?project=project-a&region=RegionOne",
      });
    }

    const observed = settleOperationMessage([soft, instance], soft.key, "succeeded", 5_000);
    const [deleted, old, recoverable] = settleOperationMessage(
      [hard, observed[1], observed[0]], hard.key, { state: "succeeded", permanentlyDeleted: true }, 6_000,
    );
    const { message, details } = notificationHistoryRows([old, recoverable, deleted])[0];
    expect(message).toMatchObject({ name: launch.name, state: "succeeded", completedAt: 3_000 });
    expect(details).toMatchObject({
      title: "Instance ready", deletedResource: { label: "Resource deleted" }, actionLabel: "View deletion",
    });
    expect(new URL(details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(hard.key);
    expect(notificationHistoryRows([old, recoverable, { ...deleted, dismissed: true }])[0].details).toMatchObject({
      href: "/compute/instances", actionLabel: "View instances",
    });
  });

  it("retargets only confirmed Glance images in the active scope and preserves Nova Activity links", () => {
    const request = { kind: "glance-image-upload" as const, scope, name: "Same image name" };
    const upload = createOperationMessage({ ...request, resourceId: "image-a" }, 1_000, 1);
    const other = createOperationMessage({ ...request, resourceId: "image-b" }, 1_000, 2);
    const foreign = createOperationMessage({
      ...request, resourceId: "image-a", scope: { ...scope, projectId: "project-b" },
    }, 1_000, 3);
    const independent = createOperationMessage({ ...request, resourceId: "image-c" }, 1_000, 4);
    const source = createOperationMessage({
      kind: "instance-snapshot-create", scope, resourceId: "image-b", instanceId: "vm-a",
      bootVolumeId: null, name: "Snapshot image",
    }, 1_500, 5);
    const [snapshot] = settleOperationMessage([source], source.key, "succeeded", 2_000);
    const [pendingIssue] = settleOperationMessage([source], source.key, "failed", 2_000);
    const batch = createOperationMessage({
      kind: "glance-image-delete", scope, name: "Bulk image deletion", resourceId: "image-a", imageIds: ["image-a", "image-b"],
    }, 3_000, 6);
    const rows = notificationHistoryRows(addOperationMessage([upload, other, foreign, independent, snapshot, pendingIssue], batch));
    const [deleted, old, second, untouchedScope, untouchedImage, snap, issue] = rows;
    expect(deleted).toMatchObject({
      message: { state: "succeeded", completedAt: 3_000 },
      details: { title: "2 images deleted", href: "/compute/images", actionLabel: "View images" },
    });
    expect(old.message.completedAt).toBe(1_000);
    for (const item of [old, second, snap]) {
      expect(item.details).toMatchObject({ deletedResource: { label: "Resource deleted" }, actionLabel: "View deletion" });
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(batch.key);
    }
    expect(untouchedScope.details.href).toBe("/compute/images/image-a");
    expect(untouchedImage.details.href).toBe("/compute/images/image-c");
    expect(issue.details.href).toBe("/compute/instances/vm-a/action-log?project=project-a&region=RegionOne");
    expect(keys(filterNotificationHistory([deleted], { ...defaults, query: "image-b" }))).toEqual([batch.key]);
    expect(notificationHistoryRows([old.message, { ...batch, dismissed: true }])[0].details).toMatchObject({
      href: "/compute/images", actionLabel: "View images",
    });
  });

  it("links an Octavia removal only to the same load balancer and its topology", () => {
    const request = { scope, resourceId: "lb-a", name: "Front door" };
    const creation = createOperationMessage({ ...request, kind: "load-balancer-create" }, 1_000, 1);
    const listenerRequest = {
      ...request, kind: "octavia-listener-create", resourceId: "listener-a", loadBalancerId: request.resourceId,
    } as const;
    const listener = createOperationMessage(listenerRequest, 1_000, 2);
    const member = createOperationMessage({
      ...request, kind: "octavia-member-create", resourceId: "member-a", loadBalancerId: request.resourceId, poolId: "pool-a",
    }, 1_000, 3);
    const rule = createOperationMessage({
      ...request, kind: "octavia-l7-rule-create", resourceId: "rule-a", loadBalancerId: request.resourceId,
      policyId: "policy-a", listenerId: "listener-a",
    }, 1_000, 4);
    const unrelated = createOperationMessage({ ...listenerRequest, loadBalancerId: "lb-a-other" }, 1_000, 5);
    const otherScope = createOperationMessage({ ...listenerRequest, scope: { ...scope, regionId: "RegionTwo" } }, 1_000, 6);
    const completed = [creation, listener, member, rule, unrelated, otherScope]
      .map((item) => settleOperationMessage([item], item.key, "succeeded", 2_000)[0]);
    const deletion = createOperationMessage({ ...request, kind: "load-balancer-delete", requestId: "req-delete-lb" }, 3_000, 7);
    const initial = [deletion, ...completed];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, deletion.key, outcome, 4_000).slice(1)).toEqual(completed);
    }

    const observed = settleOperationMessage(initial, deletion.key, "succeeded", 4_000);
    const [removed, ready, ...children] = notificationHistoryRows(observed);
    expect(removed.details).toMatchObject({ title: "Load balancer deleted", href: "/networking/load-balancers" });
    expect(ready.message.completedAt).toBe(2_000);
    for (const item of [ready, ...children.slice(0, 3)]) {
      expect(item.details).toMatchObject({ deletedResource: { label: "Load balancer removed" }, actionLabel: "View deletion" });
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    }
    expect(children[3].details.href).toBe("/networking/load-balancers/lb-a-other/listeners/listener-a");
    expect(children[4].details.href).toBe("/networking/load-balancers/lb-a/listeners/listener-a");
    expect(notificationHistoryRows([ready.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
      href: "/networking/load-balancers", actionLabel: "View load balancers",
    });
  });

  it.each([
    ["listener", "listeners", "Listener"],
    ["pool", "pools", "Pool"],
  ] as const)("retargets only links through the deleted Octavia %s", (resource, collection, label) => {
    const request = { name: "Front door", scope, loadBalancerId: "lb-a", resourceId: "child-a" };
    const detailHref = `/networking/load-balancers/lb-a/${collection}/child-a`;
    const parentHref = "/networking/load-balancers/lb-a";
    const creationKind = `octavia-${resource}-create` as const;
    const deletionKind = `octavia-${resource}-delete` as const;
    const complete = (item: OperationMessage, outcome: "succeeded" | "unverified" | "failed" = "succeeded") =>
      settleOperationMessage([item], item.key, outcome, 2_000)[0];
    const ready = complete(createOperationMessage({ ...request, kind: creationKind }, 1_000, 1));
    const nested = complete(createOperationMessage(resource === "listener"
      ? { ...request, kind: "octavia-l7-rule-create", resourceId: "rule-a", listenerId: "child-a", policyId: "policy-a" }
      : { ...request, kind: "octavia-member-create", resourceId: "member-a", poolId: "child-a" }, 1_000, 2));
    const sibling = complete(createOperationMessage({ ...request, kind: creationKind, resourceId: "child-a-other" }, 1_000, 3));
    const elsewhere = complete(createOperationMessage({
      ...request, kind: creationKind, scope: { ...scope, projectId: "project-b" },
    }, 1_000, 4));
    const parent = complete(createOperationMessage({ ...request, kind: "load-balancer-create", resourceId: "lb-a" }, 1_000, 5));
    const wrongParent = complete(createOperationMessage({ ...request, kind: creationKind, loadBalancerId: "lb-b" }, 1_000, 6));
    const priorFailure = complete(createOperationMessage({ ...request, kind: deletionKind }, 1_000, 7), "failed");
    const deleteRequest = { ...request, kind: deletionKind, requestId: "req-delete-child" };
    const deletion = createOperationMessage(deleteRequest, 3_000, 8);
    expect(deletion.key).not.toBe(priorFailure.key);
    expect(createOperationMessage(deleteRequest, 3_000, 9).key).toBe(deletion.key);
    const initial = [deletion, ready, nested, sibling, elsewhere, parent, wrongParent, priorFailure];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, deletion.key, outcome, 4_000).slice(1)).toEqual(initial.slice(1));
    }

    const observed = settleOperationMessage(initial, deletion.key, "succeeded", 4_000);
    const [removed, child, nestedEntry, siblingEntry, otherEntry, parentEntry, otherParent, failure] = notificationHistoryRows(observed);
    expect(removed.details).toMatchObject({ title: `${label} deleted`, href: parentHref, actionLabel: "View load balancer" });
    for (const item of [child, nestedEntry, failure]) {
      expect(item.details).toMatchObject({ deletedResource: { label: `${label} removed` }, actionLabel: "View deletion" });
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    }
    expect(child.message.completedAt).toBe(2_000);
    expect(siblingEntry.details.href).toBe(`${detailHref}-other`);
    expect(otherEntry.details.href).toBe(detailHref);
    expect(otherParent.details.href).toBe(`/networking/load-balancers/lb-b/${collection}/child-a`);
    expect(parentEntry.details.href).toBe(parentHref);
    expect(notificationHistoryRows([{ ...child.message, state: "unverified" }, removed.message])[0].details)
      .not.toHaveProperty("deletedResource");
    expect(notificationHistoryRows([child.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
      href: parentHref, actionLabel: "View load balancer",
    });

    const parentDeletion = createOperationMessage({ ...request, kind: "load-balancer-delete", resourceId: "lb-a" }, 5_000, 9);
    const [parentReceipt, ...afterParentDeletion] =
      settleOperationMessage([parentDeletion, ...observed], parentDeletion.key, "succeeded", 6_000);
    for (const item of notificationHistoryRows([...afterParentDeletion.slice(0, 3), parentReceipt]).slice(0, 3)) {
      expect(item.details.deletedResource?.label).toBe("Load balancer removed");
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(parentDeletion.key);
    }
    expect(notificationHistoryRows(afterParentDeletion)[1].details.href).toBe("/networking/load-balancers");
  });

  it.each([
    ["member", "Pool member removed", "#member-child-a", "#members", "View members"],
    ["health-monitor", "Health monitor deleted", "#health-monitor", "", "View pool"],
  ] as const)("keeps %s removal separate from the surviving pool and any replacement", (resource, title, hash, fallback, actionLabel) => {
    const request = { name: "Backend", scope, loadBalancerId: "lb-a", poolId: "pool-a", resourceId: "child-a" };
    const poolHref = "/networking/load-balancers/lb-a/pools/pool-a";
    const creationKind = `octavia-${resource}-create` as const;
    const deletionKind = `octavia-${resource}-delete` as const;
    const complete = (item: OperationMessage, outcome: "succeeded" | "unverified" | "failed" = "succeeded") =>
      settleOperationMessage([item], item.key, outcome, 2_000)[0];
    const ready = complete(createOperationMessage({ ...request, kind: creationKind }, 1_000, 1));
    const unverified = complete(createOperationMessage({ ...request, kind: creationKind }, 1_000, 2), "unverified");
    const replacement = complete(createOperationMessage({ ...request, kind: creationKind, resourceId: "child-b" }, 1_000, 3));
    const otherPool = complete(createOperationMessage({ ...request, kind: creationKind, poolId: "pool-b" }, 1_000, 4));
    const otherScope = complete(createOperationMessage({
      ...request, kind: creationKind, scope: { ...scope, regionId: "RegionTwo" },
    }, 1_000, 5));
    const pool = complete(createOperationMessage({ ...request, kind: "octavia-pool-create", resourceId: "pool-a" }, 1_000, 6));
    const failed = complete(createOperationMessage({ ...request, kind: deletionKind }, 1_000, 7), "failed");
    const deletion = createOperationMessage({ ...request, kind: deletionKind }, 3_000, 8);
    expect(deletion.key).not.toBe(failed.key);
    const initial = [deletion, ready, replacement, otherPool, otherScope, pool, failed];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, deletion.key, outcome, 4_000).slice(1)).toEqual(initial.slice(1));
    }

    const observed = settleOperationMessage(initial, deletion.key, "succeeded", 4_000);
    const [receipt, old, newer, elsewhere, otherRegion, poolEntry, retry] = notificationHistoryRows(observed);
    expect(receipt.details).toMatchObject({ title, href: poolHref + fallback, actionLabel });
    for (const linked of [old, retry]) {
      expect(linked.details.actionLabel).toBe("View deletion");
      expect(new URL(linked.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    }
    expect(newer.details.href).toBe(poolHref + hash.replace("child-a", "child-b"));
    expect(elsewhere.details.href).toBe(poolHref.replace("pool-a", "pool-b") + hash);
    expect(otherRegion.details.href).toBe(poolHref + hash);
    expect(poolEntry.details.href).toBe(poolHref);
    expect(notificationHistoryRows([old.message, { ...receipt.message, dismissed: true }])[0].details)
      .toMatchObject({ href: poolHref + fallback, actionLabel });
    const unverifiedRow = notificationHistoryRows(
      settleOperationMessage([deletion, unverified], deletion.key, "succeeded", 4_000),
    )[1];
    expect(unverifiedRow.details.actionLabel).toBe(resource === "member" ? "View members" : "View deletion");

    const removePool = createOperationMessage({ ...request, kind: "octavia-pool-delete", resourceId: "pool-a" }, 5_000, 9);
    const afterPool = settleOperationMessage([removePool, ...observed], removePool.key, "succeeded", 6_000);
    for (const item of notificationHistoryRows(afterPool).slice(1, 3)) {
      expect(item.details.deletedResource?.label).toBe("Pool removed");
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(removePool.key);
    }
  });

  it("retargets exact routing rule links, then prefers a later policy or listener deletion", () => {
    const request = { name: "HTTPS routing", scope, loadBalancerId: "lb-a", listenerId: "listener-a" };
    const listenerHref = "/networking/load-balancers/lb-a/listeners/listener-a";
    const policyId = "policy-a";
    const ruleTarget = { ...request, policyId, resourceId: "rule-a" };
    const readyRule = { ...ruleTarget, kind: "octavia-l7-rule-create" } as const;
    const readyPolicy = { ...request, kind: "octavia-l7-policy-create", resourceId: policyId } as const;
    const previous = (request: Parameters<typeof createOperationMessage>[0], occurrence: number, outcome: "succeeded" | "failed" | "unverified" = "succeeded") => {
      const message = createOperationMessage(request, 1_000, occurrence);
      return settleOperationMessage([message], message.key, outcome, 2_000)[0];
    };
    const rule = previous(readyRule, 1);
    const siblingRule = previous({ ...readyRule, resourceId: "rule-a-other" }, 2);
    const policy = previous(readyPolicy, 3);
    const otherScope = previous({ ...readyRule, scope: { ...scope, projectId: "project-b" } }, 4);
    const otherPolicy = previous({ ...readyRule, policyId: "policy-b" }, 5);
    const otherListener = previous({ ...readyRule, listenerId: "listener-b" }, 6);
    const failed = previous({ ...ruleTarget, kind: "octavia-l7-rule-delete" }, 7, "failed");
    const unknownRule = previous(readyRule, 8, "unverified");
    const unknownPolicy = previous(readyPolicy, 9, "unverified");
    const removeRule = createOperationMessage({ ...ruleTarget, kind: "octavia-l7-rule-delete" }, 3_000, 10);
    const initial = [removeRule, rule, siblingRule, policy, otherScope, otherPolicy, otherListener, failed, unknownRule, unknownPolicy];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, removeRule.key, outcome, 4_000).slice(1)).toEqual(initial.slice(1));
    }
    const observed = settleOperationMessage(initial, removeRule.key, "succeeded", 4_000);
    const rows = notificationHistoryRows(observed);
    expect(rows[0].details).toMatchObject({ title: "Routing rule deleted", href: listenerHref + "#l7-policy-policy-a", actionLabel: "View policy" });
    for (const index of [1, 7]) {
      expect(rows[index].details).toMatchObject({ actionLabel: "View deletion", deletedResource: { label: "Routing rule removed" } });
      expect(new URL(rows[index].details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(removeRule.key);
    }
    expect(rows[2].details.href).toBe(listenerHref + "#l7-rule-rule-a-other");
    expect(rows[3].details.href).toBe(listenerHref + "#l7-policy-policy-a");
    for (const index of [4, 5]) expect(rows[index].details.href).toBe(listenerHref + "#l7-rule-rule-a");
    expect(rows[6].details.href).toBe(listenerHref.replace("listener-a", "listener-b") + "#l7-rule-rule-a");
    expect(rows[8].details.href).toBe(listenerHref + "#l7-policy-policy-a");
    expect(notificationHistoryRows([observed[1], { ...observed[0], dismissed: true }])[0].details.href)
      .toBe(listenerHref + "#l7-policy-policy-a");

    const removePolicy = createOperationMessage({ ...readyPolicy, kind: "octavia-l7-policy-delete" }, 5_000, 11);
    const afterPolicy = settleOperationMessage([removePolicy, ...observed], removePolicy.key, "succeeded", 6_000);
    const policyRows = notificationHistoryRows(afterPolicy);
    expect(policyRows[0].details).toMatchObject({ title: "Routing policy deleted", href: listenerHref + "#l7-policies" });
    for (const index of [1, 2, 3, 4, 8, 9]) {
      expect(policyRows[index].details.deletedResource?.label).toBe("Routing policy removed");
      expect(new URL(policyRows[index].details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(removePolicy.key);
    }
    for (const index of [5, 6, 7, 10]) expect(policyRows[index].details).not.toHaveProperty("deletedResource");
    expect(notificationHistoryRows(afterPolicy.slice(1))[2].details.href).toBe(listenerHref + "#l7-policies");

    const removeListener = createOperationMessage({ ...request, resourceId: request.listenerId, kind: "octavia-listener-delete" }, 7_000, 12);
    const afterListener = settleOperationMessage([removeListener, ...afterPolicy], removeListener.key, "succeeded", 8_000);
    for (const row of notificationHistoryRows(afterListener).slice(1, 4)) {
      expect(row.details.deletedResource?.label).toBe("Listener removed");
      expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(removeListener.key);
    }
  });

  it("retires key generation links only for the exact confirmed Barbican order removal", () => {
    const request = { name: "QA encryption key", scope, resourceId: "order-a" };
    const create = { ...request, kind: "barbican-order-create", orderType: "key" } as const;
    const original = createOperationMessage(create, 1_000, 1);
    const [ready] = settleOperationMessage([original], original.key, "succeeded", 2_000);
    const failed = { ...ready, state: "failed" } as const;
    const sameName = createOperationMessage({ ...create, resourceId: "order-b" }, 1_000, 2);
    const [other] = settleOperationMessage([sameName], sameName.key, "succeeded", 2_000);
    const sameElsewhere = createOperationMessage({
      ...create, scope: { ...scope, regionId: "RegionTwo" },
    }, 1_000, 3);
    const [elsewhere] = settleOperationMessage([sameElsewhere], sameElsewhere.key, "succeeded", 2_000);
    const deletion = createOperationMessage({ ...request, kind: "barbican-order-delete" }, 3_000, 4);
    expect(deletion).toMatchObject({ state: "succeeded", completedAt: 3_000 });
    for (const prior of [ready, failed]) {
      const observed = addOperationMessage([prior, other, elsewhere], deletion);
      const [removed, old, sibling, differentScope] = notificationHistoryRows(observed);
      expect(removed.details).toMatchObject({ title: "Key order deleted", href: "/key-manager/orders" });
      expect(old.message).toMatchObject({ state: prior.state, completedAt: 2_000 });
      expect(old.details).toMatchObject({ actionLabel: "View deletion", deletedResource: { label: "Order removed" } });
      expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
      expect(sibling.details.href).toBe("/key-manager/orders/order-b");
      expect(differentScope.details.href).toBe("/key-manager/orders/order-a");
      expect(notificationHistoryRows([old.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
        actionLabel: "View orders", href: "/key-manager/orders",
      });
    }

    const superseded = addOperationMessage([original, sameElsewhere], deletion);
    expect(superseded[1]).toMatchObject({ state: "unverified", unread: false, completedAt: 3_000 });
    expect(superseded[2]).toEqual(sameElsewhere);
    expect(settleOperationMessage(superseded, original.key, "succeeded", 4_000)).toBe(superseded);
  });

  it("keeps history links bound to the exact S3 bucket deletion even after name reuse", () => {
    const request = { name: "work-artifacts", resourceId: "work-artifacts", scope };
    const create = (occurrence: number) => createOperationMessage({ ...request, kind: "s3-bucket-create" }, 1_000, occurrence);
    const upload = (occurrence: number, mode: "direct" | "proxy") => createOperationMessage({
      ...request, kind: "s3-upload", mode, prefix: "builds/",
    }, 1_000, occurrence);
    const otherScope = createOperationMessage({
      ...request, kind: "s3-bucket-create", scope: { ...scope, projectId: "project-b" },
    }, 1_000, 6);
    const otherBucket = createOperationMessage({
      ...request, kind: "s3-bucket-create", resourceId: "other-bucket",
    }, 1_000, 7);
    const original = create(1);
    const originalDirect = upload(2, "direct");
    const originalProxy = upload(3, "proxy");
    const newer = create(4);
    const newerUpload = upload(5, "proxy");
    const remove = (occurrence: number) => createOperationMessage({ ...request, kind: "s3-bucket-delete" }, 1_000, occurrence);
    const first = remove(8);
    const history = [newer, newerUpload, original, originalDirect, originalProxy, otherScope, otherBucket];
    const captured = {
      bucketLinksBeforeDelete: new Set([original.key, originalDirect.key, originalProxy.key, otherScope.key, otherBucket.key]),
    };
    const initial = addOperationMessage(history, first, captured);
    expect(first).toMatchObject({ state: "succeeded", completedAt: 1_000 });
    expect(addOperationMessage(initial, first, { bucketLinksBeforeDelete: new Set([newer.key]) })).toBe(initial);
    const [receipt, newerBucket, newerFile, ...older] = notificationHistoryRows(initial);
    expect(receipt.details).toMatchObject({ title: "Bucket deleted", href: "/object-storage/buckets" });
    expect(newerBucket.details.href).toBe("/object-storage/buckets/work-artifacts");
    expect(newerFile.details.href).toBe("/object-storage/buckets/work-artifacts?prefix=builds%2F");
    for (const row of older.slice(0, 3)) {
      expect(row.message.completedAt).toBe(1_000);
      expect(row.details).toMatchObject({ actionLabel: "View deletion", deletedResource: { label: "Bucket removed" } });
      expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(first.key);
    }
    for (const row of older.slice(3)) expect(row.details).not.toHaveProperty("deletedResource");

    const second = remove(9);
    const afterSecond = addOperationMessage(initial, second, {
      bucketLinksBeforeDelete: new Set([newer.key, newerUpload.key, original.key]),
    });
    const rows = notificationHistoryRows(afterSecond);
    expect(rows[2].details.deletedResource?.key).toBe(second.key);
    expect(rows[4].details.deletedResource?.key).toBe(first.key);
    const latest = addOperationMessage(afterSecond, create(10));
    expect(notificationHistoryRows(latest)[0].details.href).toBe("/object-storage/buckets/work-artifacts");
    const dismissed = afterSecond.map(message => message.key === first.key ? { ...message, dismissed: true } : message);
    expect(notificationHistoryRows(dismissed)[4].details).toMatchObject({
      actionLabel: "View buckets", href: "/object-storage/buckets",
    });
  });

  it("protects only old bucket links while an uncertain deletion is checked", () => {
    const request = { name: "work-artifacts", resourceId: "work-artifacts", scope };
    const original = createOperationMessage({ ...request, kind: "s3-bucket-create" }, 1_000, 1);
    const oldUpload = createOperationMessage({
      ...request, kind: "s3-upload", mode: "direct", prefix: "old/",
    }, 1_001, 2);
    const unconfirmed = createOperationMessage({
      ...request, kind: "s3-bucket-delete", unconfirmed: true,
    }, 2_000, 3);
    const next = createOperationMessage({ ...request, kind: "s3-bucket-create" }, 2_001, 4);
    const pending = addOperationMessage([original, oldUpload], unconfirmed, {
      bucketLinksBeforeDelete: new Set([original.key, oldUpload.key]),
    });
    const history = addOperationMessage(pending, next);
    expect(unconfirmed.state).toBe("unverified");
    const [current, warning, ...old] = notificationHistoryRows(history);
    expect(current.details.href).toBe("/object-storage/buckets/work-artifacts");
    expect(warning.details.title).toBe("Bucket deletion unconfirmed");
    for (const row of old) {
      expect(row.message.bucketDeletedBy).toBeUndefined();
      expect(row.details).toMatchObject({
        actionLabel: "View buckets", deletedResource: { label: "Bucket deletion unconfirmed" },
      });
    }

    const confirmed = createOperationMessage({ ...request, kind: "s3-bucket-delete" }, 3_000, 5);
    const verified = addOperationMessage(history, confirmed, { verifiedBucketRemovalKey: unconfirmed.key });
    expect(verified.map(({ key }) => key)).toEqual([confirmed.key, next.key, original.key, oldUpload.key]);
    expect(verified[1]).toEqual(next);
    for (const entry of verified.slice(2)) expect(entry.bucketDeletedBy).toBe(confirmed.key);

    const differentScope = createOperationMessage({
      ...request, kind: "s3-bucket-delete", scope: { ...scope, projectId: "other-project" },
    }, 3_000, 6);
    expect(addOperationMessage(history, differentScope, { verifiedBucketRemovalKey: unconfirmed.key }).slice(1)).toEqual(history);
  });

  it.each(["owned", "shared"] as const)("retires only the deleted recordset in a zone with %s access", (zoneAccess) => {
    const request = { name: "service.example.test.", scope, zoneId: "zone-a", zoneAccess, resourceId: "record-a" };
    const change = { ...request, kind: "dns-recordset-change", operation: "create", version: 1 } as const;
    const zoneHref = `/dns/${zoneAccess === "owned" ? "zones" : "shared-zones"}/zone-a`;
    const ready = (overrides: Partial<typeof change> = {}) => {
      const item = createOperationMessage({ ...change, ...overrides }, 1_000, 1);
      return settleOperationMessage([item], item.key, "succeeded", 2_000)[0];
    };
    const original = ready();
    const replacement = ready({ resourceId: "record-b" });
    const otherScope = ready({ scope: { ...scope, projectId: "project-b" } });
    const otherZone = ready({ zoneId: "zone-b" });
    const otherAccess = ready({ zoneAccess: zoneAccess === "owned" ? "shared" : "owned" });
    const pending = createOperationMessage({ ...change, operation: "update", version: 2 }, 2_100, 2);
    const unrelatedPending = createOperationMessage({ ...change, resourceId: "record-c" }, 2_100, 3);
    const deletion = createOperationMessage({ ...request, kind: "dns-recordset-delete" }, 3_000, 4);
    expect(deletion).toMatchObject({ state: "succeeded", completedAt: 3_000 });
    const observed = addOperationMessage([original, replacement, otherScope, otherZone, otherAccess, pending, unrelatedPending], deletion);
    const [removed, old, newer, elsewhere, siblingZone, otherView, superseded, untouched] = notificationHistoryRows(observed);
    expect(removed.details).toMatchObject({
      title: "Recordset removed from Designate", reason: "DNS propagation is not verified.",
      href: zoneHref + "#zone-recordsets",
    });
    expect(old.message.completedAt).toBe(2_000);
    expect(old.details).toMatchObject({ actionLabel: "View deletion", deletedResource: { label: "Recordset removed" } });
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    expect(newer.details.href).toBe(zoneHref + "?recordset=record-b#zone-recordsets");
    for (const item of [elsewhere, siblingZone, otherView]) expect(item.details).not.toHaveProperty("deletedResource");
    expect(superseded.message).toMatchObject({ state: "unverified", unread: false });
    expect(untouched.message.state).toBe("pending");
    expect(notificationHistoryRows([old.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
      actionLabel: "View zone recordsets", href: zoneHref + "#zone-recordsets",
    });

    const deleteZone = createOperationMessage({ ...request, kind: "dns-zone-delete", resourceId: "zone-a" }, 4_000, 5);
    const afterZoneRemoval = settleOperationMessage([deleteZone, ...observed], deleteZone.key, "succeeded", 5_000);
    if (zoneAccess === "owned") {
      for (const row of notificationHistoryRows(afterZoneRemoval).slice(1, 3)) {
        expect(row.details.deletedResource?.label).toBe("Zone removed");
        expect(new URL(row.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deleteZone.key);
      }
    } else {
      expect(notificationHistoryRows(afterZoneRemoval)[1].details.href).toBe(zoneHref + "#zone-recordsets");
    }
  });

  it("retargets only owned DNS zone links and leaves import history and shared-zone access alone", () => {
    const request = { scope, resourceId: "zone-a", name: "example.test." };
    const creation = createOperationMessage({ ...request, kind: "dns-zone-create" }, 1_000, 1);
    const record = {
      ...request, kind: "dns-recordset-change", resourceId: "record-a", zoneId: "zone-a",
      operation: "create", version: 1,
    } as const;
    const owned = createOperationMessage({ ...record, zoneAccess: "owned" }, 1_000, 2);
    const shared = createOperationMessage({ ...record, zoneAccess: "shared", resourceId: "record-b" }, 1_000, 3);
    const exportFile = createOperationMessage({
      ...request, kind: "dns-zone-export", resourceId: "export-a", zoneId: "zone-a",
    }, 1_000, 4);
    const imported = createOperationMessage({ ...request, kind: "dns-zone-import", resourceId: "import-a" }, 1_000, 5);
    const otherScope = createOperationMessage({
      ...request, kind: "dns-zone-create", scope: { ...scope, projectId: "project-b" },
    }, 1_000, 6);
    const otherZone = createOperationMessage({ ...request, kind: "dns-zone-create", resourceId: "zone-a-other" }, 1_000, 7);
    const completed = [creation, owned, exportFile, shared, imported, otherScope, otherZone]
      .map((item) => settleOperationMessage([item], item.key, "succeeded", 2_000)[0]);
    const deletion = createOperationMessage({ ...request, kind: "dns-zone-delete", requestId: "req-delete-zone" }, 3_000, 8);
    const initial = [deletion, ...completed];
    for (const outcome of ["failed", "unverified"] as const) {
      expect(settleOperationMessage(initial, deletion.key, outcome, 4_000).slice(1)).toEqual(completed);
    }

    const [removed, ready, added, exported, sharedEntry, importEntry, elsewhere, replacement] =
      notificationHistoryRows(settleOperationMessage(initial, deletion.key, "succeeded", 4_000));
    expect(removed.details).toMatchObject({ title: "DNS zone deleted", href: "/dns/zones", actionLabel: "View zones" });
    expect(ready.message.completedAt).toBe(2_000);
    for (const item of [ready, added, exported]) {
      expect(item.details).toMatchObject({ deletedResource: { label: "Zone removed" }, actionLabel: "View deletion" });
      expect(new URL(item.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(deletion.key);
    }
    expect(sharedEntry.details.href).toBe("/dns/shared-zones/zone-a?recordset=record-b#zone-recordsets");
    expect(importEntry.details.href).toBe("/dns/imports");
    expect(elsewhere.details.href).toBe("/dns/zones/zone-a");
    expect(replacement.details.href).toBe("/dns/zones/zone-a-other");
    expect(notificationHistoryRows([ready.message, { ...removed.message, dismissed: true }])[0].details).toMatchObject({
      href: "/dns/zones", actionLabel: "View zones",
    });
  });

  it("links only permanently deleted targets to the exact bulk receipt, including during tracking", () => {
    const [first, second] = [launch, createOperationMessage({ ...launch, resourceId: "vm-b" }, 1_000, 1)]
      .map((item) => settleOperationMessage([item], item.key, "succeeded", 2_000)[0]);
    const targets = [{ id: first.resourceId, requestId: "req-a" }, { id: second.resourceId, requestId: "req-b" }];
    const batch = createOperationMessage({
      kind: "instance-lifecycle-batch", action: "delete", resourceId: "batch-a", scope, name: "Bulk delete instances", targets,
    }, 3_000, 1);
    const initial = [batch, first, second];
    expect(updateOperationBatch(initial, batch.key, [
      { ...targets[0], requestId: "req-other", outcome: "succeeded", permanentlyDeleted: true },
    ], 4_000)).toBe(initial);
    const partial = updateOperationBatch(initial, batch.key, [
      { ...targets[0], outcome: "succeeded", permanentlyDeleted: true },
    ], 4_000);
    const finished = updateOperationBatch(partial, batch.key, [{ ...targets[1], outcome: "succeeded" }], 5_000);
    for (const history of [partial, finished]) {
      const [, deleted, recoverable] = notificationHistoryRows(history);
      expect(new URL(deleted.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(batch.key);
      expect(recoverable.details.href).toBe("/compute/instances/vm-b/overview?project=project-a&region=RegionOne");
    }
  });
});
