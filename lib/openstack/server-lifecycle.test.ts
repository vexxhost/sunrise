import { describe, expect, it } from "vitest";

import {
  canDeleteServer,
  canModifyServerAttachments,
  canRebuildServer,
  canResizeServer,
  canResolveServerResize,
  canRunServerLifecycleAction,
  createServerLifecycleReadback,
  isServerLifecycleReadbackPending,
  isServerTransitioning,
  markServersTaskStateIfStatus,
  markServerTaskStateIfStatus,
  markServersDeleting,
  mergeServerUpdates,
  selectServerPollingTargets,
  serverPollingIds,
} from "@/lib/openstack/server-lifecycle";
import { formatServerActivity } from "@/lib/openstack/server-state";
import type { Server } from "@/types/openstack";

function server(
  status: string,
  overrides: Partial<Server> = {},
): Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state"> {
  return {
    status,
    locked: false,
    "OS-EXT-STS:task_state": undefined,
    ...overrides,
  };
}

describe("server lifecycle availability", () => {
  it("only starts stopped instances and only stops running instances", () => {
    expect(canRunServerLifecycleAction(server("SHUTOFF"), "start")).toBe(true);
    expect(canRunServerLifecycleAction(server("ACTIVE"), "start")).toBe(false);
    expect(canRunServerLifecycleAction(server("ACTIVE"), "stop")).toBe(true);
    expect(canRunServerLifecycleAction(server("SHUTOFF"), "stop")).toBe(false);
  });

  it("offers reboot only for stable running instances", () => {
    expect(canRunServerLifecycleAction(server("ACTIVE"), "soft-reboot")).toBe(
      true,
    );
    expect(canRunServerLifecycleAction(server("ACTIVE"), "hard-reboot")).toBe(
      true,
    );
    expect(
      canRunServerLifecycleAction(
        server("ACTIVE", { "OS-EXT-STS:task_state": "image_uploading" }),
        "hard-reboot",
      ),
    ).toBe(false);
  });

  it("only pauses active instances and unpauses paused instances", () => {
    expect(canRunServerLifecycleAction(server("ACTIVE"), "pause")).toBe(true);
    expect(canRunServerLifecycleAction(server("PAUSED"), "pause")).toBe(false);
    expect(canRunServerLifecycleAction(server("PAUSED"), "unpause")).toBe(true);
    expect(canRunServerLifecycleAction(server("SUSPENDED"), "unpause")).toBe(
      false,
    );
    expect(
      canRunServerLifecycleAction(
        server("PAUSED", { locked: true }),
        "unpause",
      ),
    ).toBe(false);
    expect(
      canRunServerLifecycleAction(
        server("PAUSED", { "OS-EXT-STS:task_state": "unpausing" }),
        "unpause",
      ),
    ).toBe(false);
  });

  it("only suspends idle active instances and resumes idle suspended instances", () => {
    expect(canRunServerLifecycleAction(server("ACTIVE"), "suspend")).toBe(true);
    expect(canRunServerLifecycleAction(server("PAUSED"), "suspend")).toBe(
      false,
    );
    expect(canRunServerLifecycleAction(server("SUSPENDED"), "resume")).toBe(
      true,
    );
    expect(canRunServerLifecycleAction(server("PAUSED"), "resume")).toBe(false);
    expect(canRunServerLifecycleAction(server("ACTIVE"), "resume")).toBe(false);
    expect(
      canRunServerLifecycleAction(
        server("SUSPENDED", { locked: true }),
        "resume",
      ),
    ).toBe(false);
    expect(
      canRunServerLifecycleAction(
        server("ACTIVE", { "OS-EXT-STS:task_state": "suspending" }),
        "suspend",
      ),
    ).toBe(false);
  });

  it("shelves eligible power states and unshelves either stable shelf state", () => {
    for (const status of ["ACTIVE", "SHUTOFF", "PAUSED", "SUSPENDED"]) {
      expect(canRunServerLifecycleAction(server(status), "shelve")).toBe(true);
      expect(canRunServerLifecycleAction(server(status), "unshelve")).toBe(
        false,
      );
    }
    for (const status of ["SHELVED", "SHELVED_OFFLOADED"]) {
      expect(canRunServerLifecycleAction(server(status), "unshelve")).toBe(
        true,
      );
      expect(canRunServerLifecycleAction(server(status), "shelve")).toBe(false);
      expect(canRunServerLifecycleAction(server(status), "start")).toBe(false);
      expect(
        canRunServerLifecycleAction(
          server(status, { locked: true }),
          "unshelve",
        ),
      ).toBe(false);
      expect(
        canRunServerLifecycleAction(
          server(status, { "OS-EXT-STS:task_state": "shelving_offloading" }),
          "unshelve",
        ),
      ).toBe(false);
    }
    expect(canRunServerLifecycleAction(server("ERROR"), "shelve")).toBe(false);
  });

  it("recognizes both task states and Nova status transitions", () => {
    expect(isServerTransitioning(server("REBUILD"))).toBe(true);
    expect(
      isServerTransitioning(
        server("ACTIVE", { "OS-EXT-STS:task_state": "powering_off" }),
      ),
    ).toBe(true);
    expect(isServerTransitioning(server("ACTIVE"))).toBe(false);
  });

  it("blocks destructive and rebuild actions for locked instances", () => {
    const locked = server("ACTIVE", { locked: true });
    expect(canDeleteServer(locked)).toBe(false);
    expect(canRebuildServer(locked)).toBe(false);
  });

  it("locks only unlocked, idle instances and unlocks only locked, idle instances", () => {
    expect(canRunServerLifecycleAction(server("ACTIVE"), "lock")).toBe(true);
    expect(canRunServerLifecycleAction(server("ACTIVE"), "unlock")).toBe(false);
    const locked = server("ACTIVE", { locked: true });
    expect(canRunServerLifecycleAction(locked, "lock")).toBe(false);
    expect(canRunServerLifecycleAction(locked, "unlock")).toBe(true);
    expect(canRunServerLifecycleAction(locked, "stop")).toBe(false);
    expect(
      canRunServerLifecycleAction(
        server("SOFT_DELETED", { locked: true }),
        "unlock",
      ),
    ).toBe(false);
    expect(canRunServerLifecycleAction(server("DELETED"), "lock")).toBe(false);
    expect(
      canRunServerLifecycleAction(
        server("ACTIVE", { "OS-EXT-STS:task_state": "pausing" }),
        "lock",
      ),
    ).toBe(false);
  });

  it("allows rebuild only from stable recoverable states", () => {
    expect(canRebuildServer(server("ACTIVE"))).toBe(true);
    expect(canRebuildServer(server("SHUTOFF"))).toBe(true);
    expect(canRebuildServer(server("ERROR"))).toBe(true);
    expect(canRebuildServer(server("BUILD"))).toBe(false);
  });

  it("offers resize only from stable active or stopped states", () => {
    expect(canResizeServer(server("ACTIVE"))).toBe(true);
    expect(canResizeServer(server("SHUTOFF"))).toBe(true);
    expect(canResizeServer(server("ERROR"))).toBe(false);
    expect(canResizeServer(server("RESIZE"))).toBe(false);
  });

  it("treats VERIFY_RESIZE as a decision state instead of a transition", () => {
    const awaitingDecision = server("VERIFY_RESIZE");
    expect(isServerTransitioning(awaitingDecision)).toBe(false);
    expect(canResolveServerResize(awaitingDecision)).toBe(true);
    expect(
      canResolveServerResize(
        server("VERIFY_RESIZE", { "OS-EXT-STS:task_state": "resize_finish" }),
      ),
    ).toBe(false);
  });

  it("allows attachment changes only while the instance is stable", () => {
    expect(canModifyServerAttachments(server("ACTIVE"))).toBe(true);
    expect(canModifyServerAttachments(server("SHUTOFF"))).toBe(true);
    expect(canModifyServerAttachments(server("BUILD"))).toBe(false);
    expect(canModifyServerAttachments(server("ACTIVE", { locked: true }))).toBe(
      false,
    );
  });

  it("keeps polling alive when Nova has not exposed a resize transition yet", () => {
    const active = server("ACTIVE");
    const expected = new Set(["ACTIVE", "SHUTOFF"]);
    const marked = markServerTaskStateIfStatus(active, expected, "resize_prep");

    expect(marked["OS-EXT-STS:task_state"]).toBe("resize_prep");
    expect(isServerTransitioning(marked)).toBe(true);
    expect(
      markServerTaskStateIfStatus(server("RESIZE"), expected, "resize_prep"),
    ).toEqual(server("RESIZE"));
  });

  it("marks only matching cached servers for continued transition polling", () => {
    const current = [
      { ...server("VERIFY_RESIZE"), id: "server-a" },
      { ...server("ACTIVE"), id: "server-b" },
    ];
    const next = markServersTaskStateIfStatus(
      current,
      new Set(["server-a"]),
      new Set(["VERIFY_RESIZE"]),
      "resize_confirming",
    );

    expect(next[0]?.["OS-EXT-STS:task_state"]).toBe("resize_confirming");
    expect(next[1]).toBe(current[1]);
  });
});

describe("server polling updates", () => {
  const first = { id: "server-a", status: "ACTIVE" };
  const second = { id: "server-b", status: "ACTIVE" };

  it("polls accepted IDs even when the first-page refresh loses their rows", () => {
    const firstPageServer = { ...server("ACTIVE"), id: first.id } as Server;
    const firstPage = [firstPageServer];
    const regular = selectServerPollingTargets(firstPage, firstPage, new Set());
    expect(regular).toEqual([]);
    expect(
      serverPollingIds(
        regular.map(({ id }) => id),
        [second.id],
      ),
    ).toEqual([second.id]);
    expect(serverPollingIds([first.id, second.id], [second.id])).toEqual([
      first.id,
      second.id,
    ]);
  });

  it.each([
    ["pause", "ACTIVE", "PAUSED", "pausing", "Pause requested", 45_000],
    ["unpause", "PAUSED", "ACTIVE", "unpausing", "Unpause requested", 45_000],
    [
      "suspend",
      "ACTIVE",
      "SUSPENDED",
      "suspending",
      "Suspend requested",
      120_000,
    ],
    ["resume", "SUSPENDED", "ACTIVE", "resuming", "Resume requested", 120_000],
    [
      "unshelve",
      "SHELVED_OFFLOADED",
      "ACTIVE",
      "unshelving",
      "Unshelve requested",
      300_000,
    ],
  ] as const)(
    "keeps reading back %s until Nova confirms a stable state or the deadline",
    (action, before, expectedStatus, task, label, timeout) => {
      const target = createServerLifecycleReadback(action, 100);
      if (!target)
        throw new Error("An accepted power action must have a readback target");
      expect(target).toEqual({
        expectedStatuses: [expectedStatus],
        label,
        acceptedAt: 100,
        expiresAt: 100 + timeout,
      });
      const now = 110;
      expect(isServerLifecycleReadbackPending(target, now)).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, now, {
          server: server(before),
          updatedAt: 105,
        }),
      ).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, now, {
          server: server(expectedStatus),
          updatedAt: 99,
        }),
      ).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, now, {
          server: server(expectedStatus, { "OS-EXT-STS:task_state": task }),
          updatedAt: 105,
        }),
      ).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, now, {
          server: server(expectedStatus),
          updatedAt: 105,
        }),
      ).toBe(false);
      expect(
        isServerLifecycleReadbackPending(target, now, {
          server: server("ERROR"),
          updatedAt: 105,
        }),
      ).toBe(false);
      expect(isServerLifecycleReadbackPending(target, target.expiresAt)).toBe(
        false,
      );
    },
  );

  it("tracks shelving through automatic offload and accepts either completed state", () => {
    const target = createServerLifecycleReadback("shelve", 100);
    if (!target) throw new Error("Shelve must have a readback target");
    expect(target).toEqual({
      expectedStatuses: ["SHELVED", "SHELVED_OFFLOADED"],
      label: "Shelve requested",
      acceptedAt: 100,
      expiresAt: 300_100,
    });
    expect(
      isServerLifecycleReadbackPending(target, 110, {
        server: server("ACTIVE"),
        updatedAt: 110,
      }),
    ).toBe(true);
    expect(
      isServerLifecycleReadbackPending(target, 110, {
        server: server("SHELVED", {
          "OS-EXT-STS:task_state": "shelving_offloading",
        }),
        updatedAt: 110,
      }),
    ).toBe(true);
    for (const status of ["SHELVED", "SHELVED_OFFLOADED"]) {
      expect(
        isServerLifecycleReadbackPending(target, 110, {
          server: server(status),
          updatedAt: 110,
        }),
      ).toBe(false);
    }
    expect(isServerLifecycleReadbackPending(target, target.expiresAt)).toBe(
      false,
    );
  });

  it("does not assign readback targets to actions that do not use this watcher", () => {
    expect(createServerLifecycleReadback("start", 100)).toBeNull();
    expect(createServerLifecycleReadback("delete", 100)).toBeNull();
  });

  it.each([
    ["lock", true],
    ["unlock", false],
  ] as const)(
    "tracks %s from a fresh lock observation regardless of power state",
    (action, expectedLocked) => {
      const target = createServerLifecycleReadback(action, 100);
      if (!target)
        throw new Error("An accepted lock action must have a readback target");
      expect(target).toMatchObject({ expectedLocked, expiresAt: 45_100 });
      expect(
        isServerLifecycleReadbackPending(target, 110, {
          server: server("ACTIVE", { locked: !expectedLocked }),
          updatedAt: 105,
        }),
      ).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, 110, {
          server: server("ACTIVE", { locked: expectedLocked }),
          updatedAt: 99,
        }),
      ).toBe(true);
      expect(
        isServerLifecycleReadbackPending(target, 110, {
          server: server("ACTIVE", { locked: expectedLocked }),
          updatedAt: 105,
        }),
      ).toBe(false);
      expect(isServerLifecycleReadbackPending(target, target.expiresAt)).toBe(
        false,
      );
    },
  );

  it("does not keep polling a server that has finished entering rescue mode", () => {
    const rescued = { ...server("RESCUE"), id: first.id } as Server;
    const rescuing = {
      ...server("RESCUE", { "OS-EXT-STS:task_state": "rescuing" }),
      id: second.id,
    } as Server;
    expect(
      selectServerPollingTargets(
        [rescued, rescuing],
        [rescued, rescuing],
        new Set(),
      ),
    ).toEqual([rescuing]);
  });

  it("preserves the list reference when poll data is unchanged", () => {
    const existing = [first, second];
    const result = mergeServerUpdates(existing, new Map([[first.id, first]]));

    expect(result).toBe(existing);
  });

  it("returns a new list only when a polled server changes", () => {
    const existing = [first, second];
    const updated = { ...first, status: "REBOOT" };
    const result = mergeServerUpdates(
      existing,
      new Map([[updated.id, updated]]),
    );

    expect(result).not.toBe(existing);
    expect(result).toEqual([updated, second]);
    expect(result[1]).toBe(second);
  });

  it("ignores updates for servers outside the current list", () => {
    const existing = [first, second];
    const result = mergeServerUpdates(
      existing,
      new Map([["server-c", { id: "server-c", status: "BUILD" }]]),
    );

    expect(result).toBe(existing);
  });

  it("marks successful delete targets for transition polling", () => {
    const firstServer = { ...first, "OS-EXT-STS:task_state": undefined };
    const secondServer = { ...second, "OS-EXT-STS:task_state": undefined };
    const result = markServersDeleting(
      [firstServer, secondServer] as Server[],
      new Set([first.id]),
    );

    expect(result[0]).toMatchObject({
      id: first.id,
      status: "DELETING",
      "OS-EXT-STS:task_state": "deleting",
    });
    expect(result[1]).toBe(secondServer);
  });

  it("polls pending deletions even when they are outside the visible page", () => {
    const hiddenDeleting = {
      ...second,
      "OS-EXT-STS:task_state": undefined,
    } as Server;
    const visibleStable = {
      ...first,
      "OS-EXT-STS:task_state": undefined,
    } as Server;

    expect(
      selectServerPollingTargets(
        [visibleStable, hiddenDeleting],
        [visibleStable],
        new Set([hiddenDeleting.id]),
      ),
    ).toEqual([hiddenDeleting]);
  });

  it("deduplicates visible transitions that are also pending deletion", () => {
    const deleting = {
      ...first,
      status: "DELETING",
      "OS-EXT-STS:task_state": "deleting",
    } as Server;

    expect(
      selectServerPollingTargets(
        [deleting, second as Server],
        [deleting],
        new Set([deleting.id]),
      ),
    ).toEqual([deleting]);
  });
});

describe("server activity labels", () => {
  it("prefers Nova task detail while an instance is transitioning", () => {
    expect(formatServerActivity("ACTIVE", "powering_off")).toBe("Stopping");
    expect(formatServerActivity("REBUILD", undefined)).toBe("Rebuild");
  });
});
