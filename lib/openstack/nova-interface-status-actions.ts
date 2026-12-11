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

const uuid = z.uuid().toLowerCase();
const requestIdSchema = z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const receiptSchema = z.object({
  action: z.enum(["attach", "detach"]),
  serverId: uuid,
  ports: z.array(z.object({ portId: uuid, requestId: requestIdSchema })).min(1).max(100),
}).refine(({ action, ports }) =>
  (action === "detach" || ports.length === 1) &&
  new Set(ports.map(({ portId }) => portId)).size === ports.length &&
  new Set(ports.map(({ requestId }) => requestId)).size === ports.length,
);
const serverSchema = z.object({
  server: z.object({ id: uuid, tenant_id: z.string(), status: z.string() }),
});
const activitySchema = z.object({
  instanceAction: z.object({
    action: z.string(),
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
const interfacesSchema = z.object({
  interfaceAttachments: z.array(z.object({ port_id: uuid })),
});

export async function getNovaInterfaceStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(reference);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid interface change receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Compute is unavailable.", retryable: false,
    }, active);

  const { action, serverId, ports } = parsed.data;
  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify this interface change in the active project.", retryable: false,
  }, active);
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Instance interface status checked.",
  });
  const serverPath = `/servers/${serverId}`;
  const nova = {
    regionId, serviceType: "compute", serviceName: "nova",
    errorMode: "throw", apiVersion: "compute 2.79",
  } as const;
  try {
    const server = serverSchema.safeParse(await openstackRequest({
      ...nova, path: serverPath,
    })).data?.server;
    if (!server || server.id !== serverId || normalizeMutationProjectId(server.tenant_id) !== owner ||
        server.status === "DELETED" || server.status === "SOFT_DELETED")
      return notVerified();
    const finishedPorts: string[] = [];
    let failed = false;
    for (const { portId, requestId } of ports) {
      const activity = activitySchema.safeParse(await openstackRequest({
        ...nova, path: `${serverPath}/os-instance-actions/${requestId}`,
      })).data?.instanceAction;
      if (!activity || activity.action !== `${action}_interface` ||
          activity.instance_uuid !== serverId || activity.request_id !== requestId ||
          normalizeMutationProjectId(activity.project_id) !== owner)
        return notVerified();
      const events = activity.events?.filter(({ event }) => event === `compute_${action}_interface`);
      if (events?.some(({ finish_time }) => !finish_time)) return checked("pending");
      if (activity.message === "Error" || events?.some(({ result }) => result === "Error")) {
        failed = true;
      } else if (events?.some(({ result }) => result === "Success")) {
        finishedPorts.push(portId);
      } else {
        return checked("pending");
      }
    }
    if (!finishedPorts.length) return checked("failed");

    // Both retained and deleted ports disappear from the instance's interface
    // list. A missing port or an unreadable list is not proof of detachment.
    const interfaces = interfacesSchema.safeParse(await openstackRequest({
      ...nova, path: `${serverPath}/os-interface`,
    })).data?.interfaceAttachments;
    if (!interfaces) return notVerified();
    const attachedPorts = new Set(interfaces.map(({ port_id }) => port_id));
    if (!finishedPorts.every((portId) => attachedPorts.has(portId) === (action === "attach")))
      return checked("pending");
    return checked(failed ? "failed" : "succeeded");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify this interface change.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
