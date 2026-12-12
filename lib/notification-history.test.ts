import { describe, expect, it } from "vitest";
import {
  filterNotificationHistory,
  notificationEntryParam,
  notificationHistoryRows,
  type NotificationHistoryRow,
} from "./notification-history";
import {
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
  it("uses the existing messages, exact links and display-safe outcome reason", () => {
    const [item] = notificationHistoryRows([failed]);
    expect(item.message).toBe(failed);
    expect(item.details).toMatchObject({
      serviceName: "Compute",
      title: "Instance launch failed",
      reason: "No suitable compute host was available.",
      href: "/compute/instances/vm-a/action-log",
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
    expect(restored.details.href).toBe("/compute/instances/vm-a/action-log");
  });

  it("preserves the original notification and links to the exact confirmed deletion in history", () => {
    const [deleted, old] = settleOperationMessage([ready, deletion], deletion.key, "succeeded", 7_000);
    const rows = notificationHistoryRows([old, deleted]);
    expect(rows[0].message).toMatchObject({ name: ready.name, state: "succeeded", completedAt: 4_000 });
    expect(rows[0].details).toMatchObject({ title: "Volume ready", resourceDeleted: true, actionLabel: "View deletion" });
    const url = new URL(rows[0].details.href, "https://sunrise.test");
    expect(url.pathname).toBe("/notifications");
    expect(url.searchParams.get(notificationEntryParam)).toBe(deleted.key);
    expect(keys(filterNotificationHistory(rows, { ...defaults, query: "resource deleted" }))).toEqual([ready.key]);
  });

  it("falls back to the volume list when the deletion is dismissed or unavailable", () => {
    const [deleted, old] = settleOperationMessage([ready, deletion], deletion.key, "succeeded", 7_000);
    const wrongScope = createOperationMessage({ ...deletion, scope: { ...scope, regionId: "RegionTwo" } }, 6_000, 4);
    const [other] = settleOperationMessage([wrongScope], wrongScope.key, "succeeded", 7_000);
    for (const history of [[old, { ...deleted, dismissed: true }], [old, other], [old]]) {
      expect(notificationHistoryRows(history)[0].details).toMatchObject({
        resourceDeleted: true, href: "/compute/volumes", actionLabel: "View volumes",
      });
    }
  });

  it("points a confirmed deletion to its batch even when another volume is still pending", () => {
    const batch = createOperationMessage({
      kind: "volume-delete-batch", scope, resourceId: "batch-a", name: "Bulk volume deletion",
      targets: [{ id: ready.resourceId }, { id: "another-volume" }],
    }, 6_000, 1);
    const history = updateOperationBatch([batch, ready], batch.key, [{ id: ready.resourceId, outcome: "succeeded" }], 7_000);
    const [, old] = notificationHistoryRows(history);
    expect(old.details).toMatchObject({ title: "Volume ready", resourceDeleted: true, actionLabel: "View deletion" });
    expect(new URL(old.details.href, "https://sunrise.test").searchParams.get(notificationEntryParam)).toBe(batch.key);
  });
});
