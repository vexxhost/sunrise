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
import type { OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { normalizeManilaStatus } from "./manila-lifecycle";
import { getShare } from "./manila-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const resourceId = z.uuid().toLowerCase();
const requestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("instance-resize"),
    id: resourceId,
    flavorId: z.string().min(1).max(255),
    requestId: z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
  }),
  z.object({
    kind: z.literal("share-resize"),
    id: resourceId,
    size: z.number().int().min(1).max(1_048_576),
    direction: z.enum(["extend", "shrink"]),
  }),
]);

const shareObservation = z.object({
  id: resourceId,
  project_id: z.string(),
  status: z.string(),
  size: z.number().int(),
  is_soft_deleted: z.boolean().optional(),
});

const serverObservation = z.object({
  server: z.object({
    id: resourceId,
    tenant_id: z.string(),
    status: z.string(),
    flavor: z.object({ id: z.string() }).optional(),
    locked: z.boolean().optional(),
    "OS-EXT-STS:task_state": z.string().nullish(),
  }),
});

const resizeAction = z.object({
  instanceAction: z.object({
    action: z.literal("resize"),
    instance_uuid: resourceId,
    request_id: z.string(),
    project_id: z.string(),
    message: z.string().nullish(),
    events: z.array(z.object({
      event: z.string(),
      result: z.string().nullish(),
      finish_time: z.string().nullish(),
    })).optional(),
  }),
});

const resizeFinishEvents = new Set([
  "compute_finish_resize",
  "compute_finish_snapshot_based_resize_at_dest",
]);

function shareResizeState(
  share: z.infer<typeof shareObservation>,
  size: number,
  direction: "extend" | "shrink",
): OperationReadback {
  if (share.is_soft_deleted) return "unverified";
  const status = normalizeManilaStatus(share.status);
  if (status === "available") return share.size === size ? "succeeded" : "pending";
  if (direction === "extend" && status === "extending_error") return "failed";
  if (direction === "shrink" &&
      (status === "shrinking_error" || status === "shrinking_possible_data_loss_error")) return "failed";
  return status === (direction === "extend" ? "extending" : "shrinking") ? "pending" : "unverified";
}

function instanceResizeState(
  server: z.infer<typeof serverObservation>["server"],
  action: z.infer<typeof resizeAction>["instanceAction"],
  flavorId: string,
): OperationReadback {
  const task = server["OS-EXT-STS:task_state"];
  if (task || server.status === "RESIZE" || server.status === "REVERT_RESIZE") return "pending";
  const finish = action.events?.find(({ event, finish_time }) => resizeFinishEvents.has(event) && finish_time);
  // An earlier event may have failed and been retried. The finish event takes precedence.
  if (finish?.result === "Success" && server.flavor?.id === flavorId) {
    if (server.status === "VERIFY_RESIZE") return server.locked ? "pending" : "review-required";
    if (server.status === "ACTIVE" || server.status === "SHUTOFF") return "succeeded";
  }
  if (finish?.result === "Error" || (!finish && action.message === "Error" &&
      (server.status === "ERROR" || server.status === "ACTIVE" || server.status === "SHUTOFF"))) return "failed";
  if (finish?.result === "Success" || server.status === "DELETED" || server.status === "SOFT_DELETED") return "unverified";
  return "pending";
}

export async function getResizeStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = requestSchema.safeParse(reference);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid resize receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const target = parsed.data;
  const service = target.kind === "instance-resize" ? "compute" : "share";
  if (!isServiceEnabled(getServicePolicy(), service, regionId)) {
    return mutationFailure({
      code: "service-unavailable", message: "The resize service is unavailable.", retryable: false,
    }, active);
  }

  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify the resize target in this project.", retryable: false,
  }, active);
  try {
    let data: OperationReadback;
    if (target.kind === "share-resize") {
      const readback = shareObservation.safeParse(await getShare(target.id));
      if (!readback.success || readback.data.id !== target.id ||
          normalizeMutationProjectId(readback.data.project_id) !== owner) return notVerified();
      data = shareResizeState(readback.data, target.size, target.direction);
    } else {
      const nova = { regionId, serviceType: "compute", serviceName: "nova", errorMode: "throw" } as const;
      const serverPath = `/servers/${target.id}`;
      // Nova 2.46 still returns the exact flavor ID, rather than only its original name.
      const readback = serverObservation.safeParse(await openstackRequest({
        ...nova, path: serverPath, apiVersion: "compute 2.46",
      }));
      const server = readback.data?.server;
      if (!server || server.id !== target.id || normalizeMutationProjectId(server.tenant_id) !== owner) return notVerified();

      const detail = resizeAction.safeParse(await openstackRequest({
        ...nova, path: `${serverPath}/os-instance-actions/${target.requestId}`, apiVersion: "compute 2.79",
      }));
      const action = detail.data?.instanceAction;
      if (!action || action.instance_uuid !== target.id || action.request_id !== target.requestId ||
          normalizeMutationProjectId(action.project_id) !== owner) return notVerified();
      data = instanceResizeState(server, action, target.flavorId);
    }
    return mutationSuccess({ data, scope: active, message: "Resize status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify resize status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
