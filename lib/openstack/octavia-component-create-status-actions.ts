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
const target = { id: uuid, loadBalancerId: uuid };
const requestSchema = z.discriminatedUnion("kind", [
  z.object({ ...target, kind: z.enum(["octavia-listener-create", "octavia-pool-create"]) }),
  z.object({ ...target, poolId: uuid, kind: z.enum(["octavia-member-create", "octavia-health-monitor-create"]) }),
]);
const identitySchema = z.object({
  id: uuid,
  project_id: z.string(),
});
const singleParent = z.tuple([z.object({ id: uuid })]);
const loadBalancerChild = identitySchema.extend({ loadbalancers: singleParent });
const provisioning = { provisioning_status: z.string() };
const componentSchema = loadBalancerChild.extend(provisioning);
const memberSchema = identitySchema.extend({ ...provisioning, pool_id: uuid.optional() });
const monitorSchema = identitySchema.extend({ ...provisioning, pools: singleParent });

const resourceNames = {
  "octavia-listener-create": "listener",
  "octavia-pool-create": "pool",
  "octavia-member-create": "pool member",
  "octavia-health-monitor-create": "health monitor",
} as const;

async function readComponent(regionId: string, key: string, path: string, ...fields: string[]) {
  const query = new URLSearchParams(["id", "project_id", ...fields].map((field) => ["fields", field]));
  const payload = await openstackRequest<Record<string, unknown>>({
    regionId,
    serviceType: "load-balancer",
    serviceName: "octavia",
    path: `/v2/lbaas/${path}?${query}`,
    errorMode: "throw",
  });
  return payload?.[key];
}

export async function getOctaviaComponentCreateStatus(
  scope: MutationScope,
  kind: unknown,
  id: unknown,
  loadBalancerId: unknown,
  poolId?: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = requestSchema.safeParse({ kind, id, loadBalancerId, poolId });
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
  const resource = resourceNames[request.kind];
  const notVerified = () => mutationFailure({
    code: "not-found",
    message: `Could not verify the ${resource} on this load balancer.`,
    retryable: false,
  }, active);
  const matches = (component: z.infer<typeof identitySchema>, id: string) =>
    component.id === id && normalizeMutationProjectId(component.project_id) ===
      normalizeMutationProjectId(active.projectId);

  try {
    let status: string;
    if ("poolId" in request) {
      const poolPath = `pools/${request.poolId}`;
      const pool = loadBalancerChild.safeParse(
        await readComponent(regionId, "pool", poolPath, "loadbalancers"),
      );
      if (!pool.success || !matches(pool.data, request.poolId) ||
          pool.data.loadbalancers[0].id !== request.loadBalancerId) return notVerified();

      if (request.kind === "octavia-member-create") {
        const member = memberSchema.safeParse(await readComponent(
          regionId, "member", `${poolPath}/members/${request.id}`, "pool_id", "provisioning_status",
        ));
        // Octavia scopes the member URL to the pool even when it omits pool_id.
        if (!member.success || !matches(member.data, request.id) ||
            (member.data.pool_id && member.data.pool_id !== request.poolId)) return notVerified();
        status = member.data.provisioning_status;
      } else {
        const monitor = monitorSchema.safeParse(await readComponent(
          regionId, "healthmonitor", `healthmonitors/${request.id}`, "pools", "provisioning_status",
        ));
        if (!monitor.success || !matches(monitor.data, request.id) ||
            monitor.data.pools[0].id !== request.poolId) return notVerified();
        status = monitor.data.provisioning_status;
      }
    } else {
      const component = componentSchema.safeParse(await readComponent(
        regionId, resource, `${resource}s/${request.id}`, "loadbalancers", "provisioning_status",
      ));
      if (!component.success || !matches(component.data, request.id) ||
          component.data.loadbalancers[0].id !== request.loadBalancerId) return notVerified();
      status = component.data.provisioning_status;
    }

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
