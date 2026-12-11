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
const requestSchema = z.object({
  kind: z.enum(["octavia-listener-create", "octavia-pool-create"]),
  id: uuid,
  loadBalancerId: uuid,
});
const componentSchema = z.object({
  id: uuid,
  project_id: z.string(),
  loadbalancers: z.tuple([z.object({ id: uuid })]),
  provisioning_status: z.string(),
});
const fields = new URLSearchParams([
  ["fields", "id"],
  ["fields", "project_id"],
  ["fields", "loadbalancers"],
  ["fields", "provisioning_status"],
]);

export async function getOctaviaComponentCreateStatus(
  scope: MutationScope,
  kind: unknown,
  id: unknown,
  loadBalancerId: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = requestSchema.safeParse({ kind, id, loadBalancerId });
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid load balancer component reference.",
      retryable: false,
    }, scope);
  }

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "load-balancer", regionId)) {
    return mutationFailure({
      code: "service-unavailable",
      message: "Load Balancing is unavailable.",
      retryable: false,
    }, active);
  }

  const request = parsed.data;
  const resource = request.kind === "octavia-listener-create" ? "listener" : "pool";
  try {
    const payload = await openstackRequest<Record<string, unknown>>({
      regionId,
      serviceType: "load-balancer",
      serviceName: "octavia",
      path: `/v2/lbaas/${resource}s/${request.id}?${fields}`,
      errorMode: "throw",
    });
    const component = componentSchema.safeParse(payload?.[resource]);
    if (!component.success || component.data.id !== request.id ||
        component.data.loadbalancers[0].id !== request.loadBalancerId ||
        normalizeMutationProjectId(component.data.project_id) !==
          normalizeMutationProjectId(active.projectId)) {
      return mutationFailure({
        code: "not-found",
        message: `Could not verify the ${resource} on this load balancer.`,
        retryable: false,
      }, active);
    }

    const status = component.data.provisioning_status;
    const data = status === "ACTIVE" ? "succeeded"
      : status === "ERROR" ? "failed"
      : status === "PENDING_CREATE" || status === "PENDING_UPDATE" ? "pending"
      : "unverified";
    return mutationSuccess({ data, message: "Component provisioning status checked.", scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: `Could not verify ${resource} provisioning status.`,
      retryable: error instanceof OpenStackConnectionError || status === 404 ||
        status === 408 || status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
