import type { Server } from "@/types/openstack";

export type ServerLifecycleAction =
  | "start"
  | "stop"
  | "pause"
  | "unpause"
  | "suspend"
  | "resume"
  | "soft-reboot"
  | "hard-reboot";

const PAUSE_READBACK_TIMEOUT_MS = 45_000;
const SUSPEND_READBACK_TIMEOUT_MS = 120_000;

export type ServerPowerReadback = {
  expectedStatus: "ACTIVE" | "PAUSED" | "SUSPENDED";
  label: string;
  acceptedAt: number;
  expiresAt: number;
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
  if (server.locked || isServerTransitioning(server)) {
    return false;
  }

  const status = normalizedStatus(server);

  switch (action) {
    case "start":
      return status === "SHUTOFF";
    case "unpause":
      return status === "PAUSED";
    case "resume":
      return status === "SUSPENDED";
    case "stop":
    case "pause":
    case "suspend":
    case "soft-reboot":
    case "hard-reboot":
      return status === "ACTIVE";
  }
}

export function createServerPowerReadback(
  action: ServerLifecycleAction | "delete",
  acceptedAt: number,
): ServerPowerReadback | null {
  const pauseExpiresAt = acceptedAt + PAUSE_READBACK_TIMEOUT_MS;
  const suspendExpiresAt = acceptedAt + SUSPEND_READBACK_TIMEOUT_MS;
  switch (action) {
    case "pause":
      return {
        expectedStatus: "PAUSED",
        label: "Pause requested",
        acceptedAt,
        expiresAt: pauseExpiresAt,
      };
    case "unpause":
      return {
        expectedStatus: "ACTIVE",
        label: "Unpause requested",
        acceptedAt,
        expiresAt: pauseExpiresAt,
      };
    case "suspend":
      return {
        expectedStatus: "SUSPENDED",
        label: "Suspend requested",
        acceptedAt,
        expiresAt: suspendExpiresAt,
      };
    case "resume":
      return {
        expectedStatus: "ACTIVE",
        label: "Resume requested",
        acceptedAt,
        expiresAt: suspendExpiresAt,
      };
    default:
      return null;
  }
}

export function isServerPowerReadbackPending(
  target: ServerPowerReadback,
  now: number,
  observation?: {
    server: Pick<Server, "status" | "OS-EXT-STS:task_state">;
    updatedAt: number;
  },
) {
  if (now >= target.expiresAt) return false;
  if (!observation || observation.updatedAt < target.acceptedAt) return true;
  const { server } = observation;
  const status = normalizedStatus(server);
  return (
    isServerTransitioning(server) ||
    (status !== target.expectedStatus && status !== "ERROR")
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
