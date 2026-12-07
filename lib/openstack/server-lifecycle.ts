import type { Server } from "@/types/openstack";

export type ServerLifecycleAction =
  | "start"
  | "stop"
  | "pause"
  | "unpause"
  | "suspend"
  | "resume"
  | "shelve"
  | "unshelve"
  | "lock"
  | "unlock"
  | "soft-reboot"
  | "hard-reboot";

export const MAX_SERVER_LOCK_REASON_LENGTH = 255;

type LifecycleReadbackStatus =
  "ACTIVE" | "PAUSED" | "SUSPENDED" | "SHELVED" | "SHELVED_OFFLOADED";

type LifecycleReadbackExpectation =
  | { expectedStatuses: readonly LifecycleReadbackStatus[] }
  | { expectedLocked: boolean };

export type ServerLifecycleReadback = LifecycleReadbackExpectation & {
  label: string;
  acceptedAt: number;
  expiresAt: number;
};

const SHELVED_STATUSES = ["SHELVED", "SHELVED_OFFLOADED"] as const;
const LIFECYCLE_READBACKS: Partial<
  Record<
    ServerLifecycleAction,
    LifecycleReadbackExpectation & {
      label: string;
      timeout: number;
    }
  >
> = {
  pause: {
    expectedStatuses: ["PAUSED"],
    label: "Pause requested",
    timeout: 45_000,
  },
  unpause: {
    expectedStatuses: ["ACTIVE"],
    label: "Unpause requested",
    timeout: 45_000,
  },
  suspend: {
    expectedStatuses: ["SUSPENDED"],
    label: "Suspend requested",
    timeout: 120_000,
  },
  resume: {
    expectedStatuses: ["ACTIVE"],
    label: "Resume requested",
    timeout: 120_000,
  },
  shelve: {
    expectedStatuses: SHELVED_STATUSES,
    label: "Shelve requested",
    timeout: 300_000,
  },
  unshelve: {
    expectedStatuses: ["ACTIVE"],
    label: "Unshelve requested",
    timeout: 300_000,
  },
  lock: { expectedLocked: true, label: "Lock requested", timeout: 45_000 },
  unlock: { expectedLocked: false, label: "Unlock requested", timeout: 45_000 },
};

const TRANSITIONAL_STATUSES = new Set([
  "BUILD",
  "DELETING",
  "HARD_REBOOT",
  "MIGRATING",
  "PASSWORD",
  "REBOOT",
  "REBUILD",
  "RESIZE",
  "REVERT_RESIZE",
]);

function normalizedStatus(server: Pick<Server, "status">) {
  return server.status.trim().toUpperCase();
}

export function isServerTransitioning(
  server: Pick<Server, "status" | "OS-EXT-STS:task_state">,
) {
  return (
    Boolean(server["OS-EXT-STS:task_state"]) ||
    TRANSITIONAL_STATUSES.has(normalizedStatus(server))
  );
}

export function canRunServerLifecycleAction(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
  action: ServerLifecycleAction,
) {
  if (isServerTransitioning(server)) return false;
  const status = normalizedStatus(server);
  if (action === "lock" || action === "unlock") {
    return (
      !["DELETED", "SOFT_DELETED"].includes(status) &&
      server.locked === (action === "unlock")
    );
  }
  if (server.locked) return false;

  switch (action) {
    case "start":
      return status === "SHUTOFF";
    case "unpause":
      return status === "PAUSED";
    case "resume":
      return status === "SUSPENDED";
    case "shelve":
      return ["ACTIVE", "SHUTOFF", "PAUSED", "SUSPENDED"].includes(status);
    case "unshelve":
      return SHELVED_STATUSES.some((shelvedStatus) => shelvedStatus === status);
    case "stop":
    case "pause":
    case "suspend":
    case "soft-reboot":
    case "hard-reboot":
      return status === "ACTIVE";
  }
}

export function createServerLifecycleReadback(
  action: ServerLifecycleAction | "delete",
  acceptedAt: number,
): ServerLifecycleReadback | null {
  const config = action === "delete" ? undefined : LIFECYCLE_READBACKS[action];
  if (!config) return null;
  const { timeout, ...expectation } = config;
  return {
    ...expectation,
    acceptedAt,
    expiresAt: acceptedAt + timeout,
  };
}

export function isServerLifecycleReadbackPending(
  target: ServerLifecycleReadback,
  now: number,
  observation?: {
    server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">;
    updatedAt: number;
  },
) {
  if (now >= target.expiresAt) return false;
  if (!observation || observation.updatedAt < target.acceptedAt) return true;
  const { server } = observation;
  if ("expectedLocked" in target)
    return server.locked !== target.expectedLocked;
  const status = normalizedStatus(server);
  return (
    isServerTransitioning(server) ||
    (status !== "ERROR" &&
      !target.expectedStatuses.some((expected) => expected === status))
  );
}

export function canDeleteServer(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
) {
  const status = normalizedStatus(server);
  return !server.locked && status !== "DELETED" && status !== "DELETING";
}

export function canRebuildServer(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
) {
  if (server.locked || isServerTransitioning(server)) {
    return false;
  }

  return ["ACTIVE", "ERROR", "SHUTOFF"].includes(normalizedStatus(server));
}

export function canResizeServer(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
) {
  if (server.locked || isServerTransitioning(server)) {
    return false;
  }

  return ["ACTIVE", "SHUTOFF"].includes(normalizedStatus(server));
}

export function canResolveServerResize(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
) {
  return (
    !server.locked &&
    !server["OS-EXT-STS:task_state"] &&
    normalizedStatus(server) === "VERIFY_RESIZE"
  );
}

export function canModifyServerAttachments(
  server: Pick<Server, "status" | "locked" | "OS-EXT-STS:task_state">,
) {
  if (server.locked || isServerTransitioning(server)) {
    return false;
  }

  return ["ACTIVE", "PAUSED", "SHUTOFF", "SUSPENDED"].includes(
    normalizedStatus(server),
  );
}

export function mergeServerUpdates<T extends { id: string }>(
  existing: T[],
  updates: ReadonlyMap<string, T>,
) {
  let changed = false;
  const nextServers = existing.map((server) => {
    const updated = updates.get(server.id);
    if (!updated || updated === server) {
      return server;
    }

    changed = true;
    return updated;
  });

  return changed ? nextServers : existing;
}

export function markServerTaskStateIfStatus<
  T extends Pick<Server, "status" | "OS-EXT-STS:task_state">,
>(server: T, expectedStatuses: ReadonlySet<string>, taskState: string) {
  if (
    server["OS-EXT-STS:task_state"] ||
    !expectedStatuses.has(normalizedStatus(server))
  ) {
    return server;
  }

  return {
    ...server,
    "OS-EXT-STS:task_state": taskState,
  };
}

export function markServersTaskStateIfStatus<
  T extends Pick<Server, "status" | "OS-EXT-STS:task_state"> & { id: string },
>(
  existing: T[],
  serverIds: ReadonlySet<string>,
  expectedStatuses: ReadonlySet<string>,
  taskState: string,
) {
  let changed = false;
  const nextServers = existing.map((server) => {
    if (!serverIds.has(server.id)) return server;
    const updated = markServerTaskStateIfStatus(
      server,
      expectedStatuses,
      taskState,
    );
    changed = changed || updated !== server;
    return updated;
  });

  return changed ? nextServers : existing;
}

export function selectServerPollingTargets<T extends Server>(
  allServers: T[],
  visibleServers: T[],
  pendingServerIds: ReadonlySet<string>,
) {
  const targets = new Map<string, T>();

  for (const server of visibleServers) {
    if (isServerTransitioning(server)) {
      targets.set(server.id, server);
    }
  }

  for (const server of allServers) {
    if (pendingServerIds.has(server.id)) {
      targets.set(server.id, server);
    }
  }

  return [...targets.values()];
}

export function serverPollingIds(
  transitioningIds: Iterable<string>,
  acceptedIds: Iterable<string>,
) {
  return [...new Set([...transitioningIds, ...acceptedIds])];
}

export function markServersDeleting<T extends Server>(
  existing: T[],
  serverIds: ReadonlySet<string>,
) {
  let changed = false;
  const nextServers = existing.map((server) => {
    if (!serverIds.has(server.id) || normalizedStatus(server) === "DELETING") {
      return server;
    }

    changed = true;
    return {
      ...server,
      status: "DELETING",
      "OS-EXT-STS:task_state": "deleting",
    };
  });

  return changed ? nextServers : existing;
}
