import { describe, expect, it } from "vitest";
import {
  addOperationMessage,
  messagesForScope,
  operationKey,
  settleOperationMessage,
  type OperationMessage,
} from "./operation-messages";

const baseScope = { regionId: "RegionOne", projectId: "project-a" };

function launch(instanceId: string, scope = baseScope): OperationMessage {
  return {
    key: operationKey(scope, instanceId),
    service: "compute",
    action: "launch",
    instanceId,
    scope,
    name: "launch-test",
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
});
