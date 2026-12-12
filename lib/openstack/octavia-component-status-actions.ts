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
import { isOctaviaComponentDeletion, type OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const target = { id: uuid, loadBalancerId: uuid };
const requestSchema = z.discriminatedUnion("kind", [
  z.object({
    ...target,
    kind: z.enum(["octavia-listener-create", "octavia-pool-create", "octavia-listener-delete", "octavia-pool-delete"]),
  }),
  z.object({
    ...target, poolId: uuid,
    kind: z.enum(["octavia-member-create", "octavia-health-monitor-create", "octavia-member-delete", "octavia-health-monitor-delete"]),
  }),
  z.object({ ...target, listenerId: uuid, kind: z.enum(["octavia-l7-policy-create", "octavia-l7-policy-delete"]) }),
  z.object({
    ...target, listenerId: uuid, policyId: uuid, kind: z.enum(["octavia-l7-rule-create", "octavia-l7-rule-delete"]),
  }),
]);
const identitySchema = z.object({
  id: uuid,
  project_id: z.string(),
});
const referenceSchema = z.object({ id: uuid });
const referencesSchema = z.array(referenceSchema);
const singleParent = z.tuple([referenceSchema]);
const loadBalancerChild = identitySchema.extend({ loadbalancers: singleParent });
const provisioning = { provisioning_status: z.string() };
const componentSchema = loadBalancerChild.extend(provisioning);
const topologySchema = identitySchema.extend({
  listeners: referencesSchema.optional(),
  pools: referencesSchema.optional(),
});
const poolTopologySchema = z.object({
  members: referencesSchema,
  healthmonitor_id: uuid.nullish(),
});
const memberSchema = identitySchema.extend({ ...provisioning, pool_id: uuid.optional() });
const monitorSchema = identitySchema.extend({ ...provisioning, pools: singleParent });
const listenerChild = identitySchema.extend({ listener_id: uuid });
const listenerTopologySchema = z.object({ l7policies: referencesSchema });
const policyTopologySchema = z.object({ rules: referencesSchema });
const policySchema = listenerChild.extend(provisioning);
const ruleSchema = identitySchema.extend({ ...provisioning, l7policy_id: uuid.optional() });

const resourceNames = {
  "octavia-listener-create": "listener",
  "octavia-pool-create": "pool",
  "octavia-listener-delete": "listener",
  "octavia-pool-delete": "pool",
  "octavia-member-create": "pool member",
  "octavia-health-monitor-create": "health monitor",
  "octavia-member-delete": "pool member",
  "octavia-health-monitor-delete": "health monitor",
  "octavia-l7-policy-create": "routing policy",
  "octavia-l7-rule-create": "routing rule",
  "octavia-l7-policy-delete": "routing policy",
  "octavia-l7-rule-delete": "routing rule",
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

function isMissingComponent(error: unknown) {
  return error instanceof OpenStackRequestError && error.status === 404;
}

export async function getOctaviaComponentStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = requestSchema.safeParse(reference);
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
  const deleting = isOctaviaComponentDeletion(request.kind);
  const notVerified = () => mutationFailure({
    code: "not-found",
    message: `Could not verify the ${resource} on this load balancer.`,
    retryable: false,
  }, active);
  const matches = (component: z.infer<typeof identitySchema>, id: string) =>
    component.id === id && normalizeMutationProjectId(component.project_id) ===
      normalizeMutationProjectId(active.projectId);
  const belongsToLoadBalancer = (component: z.infer<typeof loadBalancerChild>, id: string) =>
    matches(component, id) && component.loadbalancers[0].id === request.loadBalancerId;
  const checkedDeletion = (data: OperationReadback) =>
    mutationSuccess({ data, message: "Component deletion status checked.", scope: active });

  try {
    let status: string;
    if ("poolId" in request) {
      const poolPath = `pools/${request.poolId}`;
      const member = request.kind === "octavia-member-create" || request.kind === "octavia-member-delete";
      const poolPayload = await readComponent(
        regionId, "pool", poolPath, "loadbalancers",
        ...(deleting ? member ? ["members"] : ["members", "healthmonitor_id"] : []),
      );
      const pool = loadBalancerChild.safeParse(poolPayload);
      if (!pool.success || !belongsToLoadBalancer(pool.data, request.poolId)) return notVerified();

      let payload: unknown;
      try {
        payload = member
          ? await readComponent(regionId, "member", `${poolPath}/members/${request.id}`, "pool_id", "provisioning_status")
          : await readComponent(regionId, "healthmonitor", `healthmonitors/${request.id}`, "pools", "provisioning_status");
      } catch (error) {
        if (!deleting || !isMissingComponent(error)) throw error;
        const topology = poolTopologySchema.safeParse(poolPayload);
        if (!topology.success) return notVerified();
        // A pool without a monitor may omit healthmonitor_id. Require its members
        // collection too, so a response containing only identity is not evidence.
        const stillReferenced = member
          ? topology.data.members.some(({ id }) => id === request.id)
          : topology.data.healthmonitor_id === request.id;
        return checkedDeletion(stillReferenced ? "pending" : "succeeded");
      }

      if (member) {
        const child = memberSchema.safeParse(payload);
        // Octavia scopes the member URL to the pool even when it omits pool_id.
        if (!child.success || !matches(child.data, request.id) ||
            (child.data.pool_id && child.data.pool_id !== request.poolId)) return notVerified();
        status = child.data.provisioning_status;
      } else {
        const monitor = monitorSchema.safeParse(payload);
        if (!monitor.success || !matches(monitor.data, request.id) ||
            monitor.data.pools[0].id !== request.poolId) return notVerified();
        status = monitor.data.provisioning_status;
      }
    } else if ("listenerId" in request) {
      const ruleTarget = "policyId" in request;
      const listenerPayload = await readComponent(
        regionId, "listener", `listeners/${request.listenerId}`, "loadbalancers",
        ...(deleting && !ruleTarget ? ["l7policies"] : []),
      );
      const listener = loadBalancerChild.safeParse(listenerPayload);
      if (!listener.success || !belongsToLoadBalancer(listener.data, request.listenerId)) return notVerified();

      if (!ruleTarget) {
        let payload: unknown;
        try {
          payload = await readComponent(regionId, "l7policy", `l7policies/${request.id}`, "listener_id", "provisioning_status");
        } catch (error) {
          if (!deleting || !isMissingComponent(error)) throw error;
          const topology = listenerTopologySchema.safeParse(listenerPayload);
          if (!topology.success) return notVerified();
          return checkedDeletion(topology.data.l7policies.some(({ id }) => id === request.id) ? "pending" : "succeeded");
        }
        const policy = policySchema.safeParse(payload);
        if (!policy.success || !matches(policy.data, request.id) ||
            policy.data.listener_id !== request.listenerId) return notVerified();
        status = policy.data.provisioning_status;
      } else {
        const policyPath = `l7policies/${request.policyId}`;
        const policyPayload = await readComponent(regionId, "l7policy", policyPath, "listener_id", ...(deleting ? ["rules"] : []));
        const policy = listenerChild.safeParse(policyPayload);
        if (!policy.success || !matches(policy.data, request.policyId) ||
            policy.data.listener_id !== request.listenerId) return notVerified();

        let payload: unknown;
        try {
          payload = await readComponent(regionId, "rule", `${policyPath}/rules/${request.id}`, "l7policy_id", "provisioning_status");
        } catch (error) {
          if (!deleting || !isMissingComponent(error)) throw error;
          const topology = policyTopologySchema.safeParse(policyPayload);
          if (!topology.success) return notVerified();
          return checkedDeletion(topology.data.rules.some(({ id }) => id === request.id) ? "pending" : "succeeded");
        }
        const rule = ruleSchema.safeParse(payload);
        // The rule endpoint is policy-scoped even when Octavia omits l7policy_id.
        if (!rule.success || !matches(rule.data, request.id) ||
            (rule.data.l7policy_id && rule.data.l7policy_id !== request.policyId)) return notVerified();
        status = rule.data.provisioning_status;
      }
    } else {
      const collection = resource === "listener" ? "listeners" : "pools";
      let payload: unknown;
      try {
        payload = await readComponent(regionId, resource, `${collection}/${request.id}`, "loadbalancers", "provisioning_status");
      } catch (error) {
        if (!deleting || !isMissingComponent(error)) throw error;
        // A missing child alone does not distinguish deletion from lost access.
        const parent = topologySchema.safeParse(await readComponent(
          regionId, "loadbalancer", `loadbalancers/${request.loadBalancerId}`, collection,
        ));
        if (!parent.success || !matches(parent.data, request.loadBalancerId)) return notVerified();
        const children = parent.data[collection];
        if (!children) return notVerified();
        return checkedDeletion(children.some((child) => child.id === request.id) ? "pending" : "succeeded");
      }
      const component = componentSchema.safeParse(payload);
      if (!component.success || !belongsToLoadBalancer(component.data, request.id)) return notVerified();
      status = component.data.provisioning_status;
    }

    if (deleting) {
      return checkedDeletion(status === "DELETED" ? "succeeded" : status === "ERROR" ? "failed" : "pending");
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
      message: `Could not verify ${resource} ${deleting ? "deletion" : "provisioning"} status.`,
      retryable: error instanceof OpenStackConnectionError || status === 404 ||
        status === 408 || status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
