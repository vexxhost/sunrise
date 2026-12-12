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
import type { OperationObservation } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const loadBalancerId = z.uuid().toLowerCase();
const identity = z.object({ id: loadBalancerId, project_id: z.string().nullish() });
const statusResponse = z.object({
  loadbalancer: identity.extend({ provisioning_status: z.string() }),
});
const inventoryResponse = z.object({
  loadbalancers: z.array(identity).max(1),
  loadbalancers_links: z.array(z.object({ rel: z.string() })).nullish(),
});

async function readLoadBalancerStatus(
  scope: MutationScope,
  id: unknown,
  operation: "provisioning" | "deletion",
): Promise<MutationResult<OperationObservation>> {
  const requestedId = loadBalancerId.safeParse(id);
  if (!requestedId.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid load balancer ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "load-balancer", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Load Balancing is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  const deleting = operation === "deletion";
  const endpoint = "/v2/lbaas/loadbalancers";
  const read = (suffix: string) => openstackRequest<unknown>({
    regionId, serviceType: "load-balancer", serviceName: "octavia",
    path: `${endpoint}${suffix}`, errorMode: "throw",
  });
  const owner = normalizeMutationProjectId(active.projectId);
  const matches = (entry: z.output<typeof identity>) =>
    entry.id === requestedId.data && normalizeMutationProjectId(entry.project_id) === owner;
  const checked = (data: OperationObservation) => mutationSuccess({
    data, message: `Load balancer ${operation} status checked.`, scope: active,
  });

  try {
    let response: unknown;
    try {
      const fields = "?fields=id&fields=project_id&fields=provisioning_status";
      response = await read(`/${requestedId.data}${deleting ? fields : ""}`);
    } catch (error) {
      if (!deleting || !(error instanceof OpenStackRequestError) || error.status !== 404) throw error;

      // Octavia hides DELETED objects. Confirm the exact ID is also absent from the project list.
      const query = new URLSearchParams({ id: requestedId.data, project_id: active.projectId });
      query.append("fields", "id");
      query.append("fields", "project_id");
      const inventory = inventoryResponse.safeParse(await read(`?${query}`));
      if (!inventory.success || inventory.data.loadbalancers.some((entry) => !matches(entry)) ||
          inventory.data.loadbalancers_links?.some(({ rel }) => rel === "next"))
        return mutationFailure({
          code: "invalid-response", message: "Could not verify the load balancer in the project inventory.", retryable: false,
        }, active);
      return checked(inventory.data.loadbalancers.length ? "pending" : "succeeded");
    }

    const { loadbalancer } = statusResponse.parse(response);
    if (!matches(loadbalancer)) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the load balancer in this project.",
          retryable: false,
        },
        active,
      );
    }

    const status = loadbalancer.provisioning_status;
    if (status === (deleting ? "DELETED" : "ACTIVE")) return checked("succeeded");
    return checked(status === "ERROR" ? "failed" : "pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    const forbidden = deleting && (status === 401 || status === 403);
    return mutationFailure(
      {
        code: forbidden ? "permission-denied" : "service-unavailable",
        message: `Could not verify load balancer ${operation} status.`,
        retryable: !deleting || error instanceof OpenStackConnectionError ||
          status === 404 || status === 408 || status === 429 || (status !== undefined && status >= 500),
      },
      active,
    );
  }
}

export async function getOctaviaLoadBalancerCreateStatus(scope: MutationScope, id: unknown) {
  return readLoadBalancerStatus(scope, id, "provisioning");
}

export async function getOctaviaLoadBalancerDeleteStatus(scope: MutationScope, id: unknown) {
  return readLoadBalancerStatus(scope, id, "deletion");
}
