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
import { openstackRequest } from "./request-server";

const loadBalancerId = z.uuid().toLowerCase();
const creationObservation = z.object({
  loadbalancer: z.object({
    id: loadBalancerId,
    project_id: z.string().nullish(),
    provisioning_status: z.string(),
  }),
});

export async function getOctaviaLoadBalancerCreateStatus(
  scope: MutationScope,
  id: unknown,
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
  try {
    const { loadbalancer } = creationObservation.parse(
      await openstackRequest({
        regionId,
        serviceType: "load-balancer",
        serviceName: "octavia",
        path: `/v2/lbaas/loadbalancers/${requestedId.data}`,
        errorMode: "throw",
      }),
    );
    if (
      loadbalancer.id !== requestedId.data ||
      normalizeMutationProjectId(loadbalancer.project_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the load balancer in this project.",
          retryable: false,
        },
        active,
      );
    }

    return mutationSuccess({
      data:
        loadbalancer.provisioning_status === "ACTIVE"
          ? "succeeded"
          : loadbalancer.provisioning_status === "ERROR"
            ? "failed"
            : "pending",
      message: "Load balancer provisioning status checked.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Could not verify load balancer provisioning status.",
        retryable: true,
      },
      active,
    );
  }
}
