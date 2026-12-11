"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import type { OperationFailure, OperationObservation, OperationReadback } from "@/lib/operation-messages";
import { novaLaunchBatchSize, novaLaunchReservationId } from "./nova-launch-reservation";
import { openstackRequest } from "./request-server";

const instanceId = z.uuid().toLowerCase();
const launchServer = z.object({
  id: instanceId,
  tenant_id: z.string().min(1),
  status: z.string(),
  "OS-EXT-STS:task_state": z.string().nullish(),
  "OS-EXT-SRV-ATTR:reservation_id": z.string().nullish(),
  fault: z.unknown().optional(),
});
const oneServer = z.object({ server: launchServer });
const reservationServers = z.object({
  servers: z.array(launchServer),
  servers_links: z.array(z.object({ rel: z.string() })).optional(),
});
const faultMessage = z.object({ message: z.string() });

type LaunchServer = z.infer<typeof launchServer>;

function launchState(server: LaunchServer): OperationObservation {
  if (server.status === "ERROR") return "failed";
  if (server.status === "ACTIVE" && !server["OS-EXT-STS:task_state"]) return "succeeded";
  return "pending";
}

function launchFailureReason(server: LaunchServer): OperationFailure["reason"] {
  const fault = faultMessage.safeParse(server.fault);
  return fault.success && /^No valid host was found(?:[.\s:]|$)/i.test(fault.data.message.trim())
    ? "nova-no-valid-host"
    : undefined;
}

function invalidTarget(scope: MutationScope, message: string) {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

async function observeNovaLaunch(
  scope: MutationScope,
  path: string,
  readback: (payload: unknown, owner: string) => OperationReadback | null,
): Promise<MutationResult<OperationReadback>> {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  try {
    const payload = await openstackRequest({
      regionId,
      serviceType: "compute",
      serviceName: "nova",
      apiVersion: "compute 2.79",
      path,
      errorMode: "throw",
    });
    const observation = readback(payload, normalizeMutationProjectId(active.projectId));
    if (observation === null) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the launch target.",
          retryable: false,
        },
        active,
      );
    }

    return mutationSuccess({
      data: observation,
      message: "Instance launch status checked.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    // A failed read (including a transient 404) is not a failed launch.
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Could not verify instance launch status.",
        retryable: true,
      },
      active,
    );
  }
}

export async function getNovaLaunchStatus(
  scope: MutationScope,
  id: unknown,
): Promise<MutationResult<OperationReadback>> {
  const requestedId = instanceId.safeParse(id);
  if (!requestedId.success) return invalidTarget(scope, "Invalid instance ID.");
  return observeNovaLaunch(scope, `/servers/${requestedId.data}`, (payload, owner) => {
    const { server } = oneServer.parse(payload);
    if (server.id !== requestedId.data || normalizeMutationProjectId(server.tenant_id) !== owner) {
      return null;
    }
    const state = launchState(server);
    const reason = state === "failed" ? launchFailureReason(server) : undefined;
    return reason ? { state: "failed", reason } : state;
  });
}

export async function getNovaLaunchBatchStatus(
  scope: MutationScope,
  reservation: unknown,
  count: unknown,
): Promise<MutationResult<OperationReadback>> {
  const receipt = novaLaunchReservationId.safeParse(reservation);
  const expected = novaLaunchBatchSize.safeParse(count);
  if (!receipt.success || !expected.success) return invalidTarget(scope, "Invalid launch reservation.");
  const query = new URLSearchParams({
    reservation_id: receipt.data,
    limit: String(expected.data + 1),
  });
  return observeNovaLaunch(scope, `/servers/detail?${query}`, (payload, owner) => {
    const { servers, servers_links: links } = reservationServers.parse(payload);
    if (servers.length > expected.data || new Set(servers.map(({ id }) => id)).size !== servers.length) {
      return null;
    }
    for (const server of servers) {
      const echoed = server["OS-EXT-SRV-ATTR:reservation_id"];
      if (normalizeMutationProjectId(server.tenant_id) !== owner ||
        (echoed != null && echoed !== receipt.data)) {
        return null;
      }
    }
    // Members may not see the reservation field; Nova applies the native filter.
    // A partial page or a batch member still spawning is not a terminal result.
    if (servers.length !== expected.data || links?.some(({ rel }) => rel === "next") ||
      servers.some((server) => launchState(server) === "pending")) {
      return "pending";
    }

    const failures = servers.filter((server) => launchState(server) === "failed");
    if (!failures.length) return "succeeded";
    return {
      state: "failed",
      batch: { failedCount: failures.length, failedInstanceId: failures[0].id },
    };
  });
}
