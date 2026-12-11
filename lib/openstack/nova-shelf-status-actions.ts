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
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { isServerTransitioning } from "./server-lifecycle";

const uuid = z.uuid().toLowerCase();
const actionKind = z.enum(["shelve", "unshelve"]);
const receiptSchema = z.object({
  id: uuid,
  action: actionKind,
  requestId: z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
});
const serverSchema = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string(),
    status: z.string(),
    "OS-EXT-STS:task_state": z.string().nullish().transform((state) => state ?? undefined),
  }),
});
const actionSchema = z.object({
  instanceAction: z.object({
    action: actionKind,
    instance_uuid: uuid,
    project_id: z.string(),
    request_id: z.string(),
    message: z.string().nullish(),
    events: z.array(z.object({
      event: z.string(),
      result: z.string().nullish(),
      finish_time: z.string().nullish(),
    })).nullish(),
  }),
});

const finishEvents = {
  shelve: new Set(["compute_shelve_instance", "compute_shelve_offload_instance"]),
  unshelve: new Set(["compute_start_instance", "compute_unshelve_instance"]),
};

function shelfReadback(
  server: z.infer<typeof serverSchema>["server"],
  action: z.infer<typeof actionSchema>["instanceAction"],
): OperationReadback {
  if (server.status === "DELETED" || server.status === "SOFT_DELETED")
    return "unverified";
  if (isServerTransitioning(server) || action.events?.some(({ finish_time }) => !finish_time))
    return "pending";

  const expectedState = action.action === "shelve"
    ? server.status === "SHELVED" || server.status === "SHELVED_OFFLOADED"
    : server.status === "ACTIVE";
  // Offloaded and on-host instances use different compute events. Scheduler
  // success alone does not mean that Nova started the guest again.
  const finish = action.events?.find(({ event, result }) =>
    finishEvents[action.action].has(event) && result === "Success",
  );
  if (finish) return expectedState ? "succeeded" : "pending";
  if (action.message === "Error" || action.events?.some(({ result }) => result === "Error"))
    return "failed";
  return "pending";
}

export async function getNovaShelfStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid shelve or unshelve receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Compute is unavailable.", retryable: false,
    }, active);

  const { id, action, requestId } = parsed.data;
  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify this instance action in the active project.", retryable: false,
  }, active);
  const path = `/servers/${id}`;
  const nova = {
    regionId, serviceName: "nova", serviceType: "compute",
    errorMode: "throw", apiVersion: "compute 2.79",
  } as const;
  try {
    const server = serverSchema.safeParse(await openstackRequest({ ...nova, path })).data?.server;
    if (!server || server.id !== id || normalizeMutationProjectId(server.tenant_id) !== owner)
      return notVerified();
    const detail = actionSchema.safeParse(await openstackRequest({
      ...nova, path: `${path}/os-instance-actions/${requestId}`,
    })).data?.instanceAction;
    if (!detail || detail.action !== action || detail.instance_uuid !== id ||
        detail.request_id !== requestId || normalizeMutationProjectId(detail.project_id) !== owner)
      return notVerified();
    return mutationSuccess({ scope: active, data: shelfReadback(server, detail), message: "Instance shelf status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify this instance action.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
