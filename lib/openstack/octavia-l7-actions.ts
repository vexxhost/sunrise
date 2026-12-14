"use server";

import { validationFailure } from "@/lib/mutation-input";

import { z } from "zod";
import { unstable_rethrow } from "next/navigation";

import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { OCTAVIA_BASELINE_MICROVERSION } from "@/lib/openstack/capabilities-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  isOctaviaAmphoraProvider,
  loadBalancerListenerPath,
} from "@/lib/openstack/octavia";
import {
  isL7HttpListener,
  isL7HttpPool,
  L7_POOL_ACTION,
  L7_POLICY_MAX_RULES,
  l7PolicyRuleIds,
  l7PoolPolicySchema,
  l7RuleSettingsSchema,
  l7RuleSetSnapshotSchema,
  l7RuleSnapshotSchema,
  readL7PoolPolicy,
  readL7RuleSet,
  sameL7PoolPolicy,
  sameL7RuleSettings,
  sameL7RuleSet,
} from "@/lib/openstack/octavia-l7-settings";
import {
  getLoadBalancer,
  getLoadBalancerListener,
  getLoadBalancerPool,
  getOctaviaListenerL7Policy,
  listOctaviaL7PolicyRules,
  listOctaviaListenerL7PolicyOrder,
} from "@/lib/openstack/octavia-server";
import { OpenStackRequestError } from "@/lib/openstack/request";

const idSchema = z.uuid().toLowerCase();
const orderChange = z
  .object({
    before: z.array(idSchema).min(2),
    position: z.number().int().min(1),
  })
  .refine(({ before, position }) => position <= before.length);
const mutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create-policy"),
    settings: l7PoolPolicySchema,
  }),
  z.object({
    action: z.literal("edit-policy"),
    policyId: idSchema,
    settings: l7PoolPolicySchema,
    source: l7PoolPolicySchema,
    order: orderChange.optional(),
  }),
  z
    .object({
      action: z.literal("set-enabled"),
      policyId: idSchema,
      enabled: z.boolean(),
      poolId: idSchema,
      sourceRules: l7RuleSetSnapshotSchema,
    })
    .refine(({ enabled, sourceRules }) => !enabled || sourceRules.length > 0),
  z.object({ action: z.literal("delete-policy"), policyId: idSchema }),
  z.object({
    action: z.literal("delete-failed-policy"),
    policyId: idSchema,
    poolId: idSchema,
    sourceRules: l7RuleSetSnapshotSchema,
  }),
  z.object({
    action: z.literal("add-rule"),
    policyId: idSchema,
    sourceRules: l7RuleSetSnapshotSchema,
    settings: l7RuleSettingsSchema,
  }),
  z.object({
    action: z.literal("edit-rule"),
    policyId: idSchema,
    sourceRule: l7RuleSnapshotSchema,
    settings: l7RuleSettingsSchema,
  }),
  z.object({
    action: z.literal("delete-rule"),
    policyId: idSchema,
    sourceRule: l7RuleSnapshotSchema,
  }),
]);

export type OctaviaL7Mutation = z.input<typeof mutationSchema>;

function conflict(
  scope: MutationScope,
  message = "A routing resource changed or is still being provisioned. Refresh and try again.",
) {
  return mutationFailure({ code: "conflict", message, retryable: true }, scope);
}

const operations = {
  "create-policy": [
    "POST",
    "create a routing policy",
    "Routing policy creation requested.",
  ],
  "edit-policy": [
    "PUT",
    "edit this routing policy",
    "Routing policy update requested.",
  ],
  "set-enabled": [
    "PUT",
    "change this routing policy state",
    "Routing policy state update requested.",
  ],
  "delete-policy": [
    "DELETE",
    "delete this routing policy",
    "Routing policy deletion requested.",
  ],
  "delete-failed-policy": [
    "DELETE",
    "delete this failed routing policy",
    "Failed routing policy deletion requested.",
  ],
  "add-rule": [
    "POST",
    "add a routing rule",
    "Routing rule creation requested.",
  ],
  "edit-rule": [
    "PUT",
    "edit this routing rule",
    "Routing rule update requested.",
  ],
  "delete-rule": [
    "DELETE",
    "delete this routing rule",
    "Routing rule deletion requested.",
  ],
} as const;

export async function mutateOctaviaL7Action(
  scope: MutationScope,
  loadBalancerId: string,
  listenerId: string,
  input: OctaviaL7Mutation,
): Promise<MutationResult<{ id: string } | null>> {
  const parent = idSchema.safeParse(loadBalancerId);
  const listenerRef = idSchema.safeParse(listenerId);
  const parsed = mutationSchema.safeParse(input);
  if (!parent.success || !listenerRef.success || !parsed.success) {
    return validationFailure(scope, "Review the routing settings and try again.");
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const parentId = parent.data;
  const targetListener = listenerRef.data;
  const { regionId, projectId } = active;
  const value = parsed.data;
  let path = "/v2/lbaas/l7policies";
  const policyId = "policyId" in value ? value.policyId : undefined;
  if (policyId) path += `/${policyId}`;
  let ruleId: string | undefined;
  let body: Record<string, unknown> | undefined;
  let poolId: string | undefined;
  try {
    const lb = await getLoadBalancer(parentId, regionId, projectId);
    if (
      lb.id !== parentId ||
      !lb.listeners?.some((ref) => ref?.id === targetListener)
    ) {
      return mutationFailure(
        mutationErrorForStatus(404, "read this listener"),
        active,
      );
    }
    if (!isOctaviaAmphoraProvider(lb.provider)) {
      return validationFailure(
        active,
        "L7 routing is not available for this load balancer provider.",
      );
    }
    if (!canChangeOctaviaListeners(lb)) return conflict(active);
    const listener = await getLoadBalancerListener(
      parentId,
      targetListener,
      regionId,
      projectId,
    );
    if (!isL7HttpListener(listener)) {
      return validationFailure(
        active,
        "L7 routing is only available on HTTP listeners.",
      );
    }
    if (!canChangeOctaviaListeners(listener)) return conflict(active);

    if (value.action === "create-policy") {
      poolId = value.settings.redirect_pool_id;
      body = {
        l7policy: {
          ...value.settings,
          action: L7_POOL_ACTION,
          admin_state_up: false,
          listener_id: targetListener,
        },
      };
    } else {
      if (!listener.l7policies?.some((ref) => ref?.id === value.policyId)) {
        return mutationFailure(
          mutationErrorForStatus(404, "read this routing policy"),
          active,
        );
      }
      const policy = await getOctaviaListenerL7Policy(
        targetListener,
        value.policyId,
        regionId,
        projectId,
      );
      const current = readL7PoolPolicy(policy);
      const ruleIds = l7PolicyRuleIds(policy);
      if (!current || !ruleIds || typeof policy.admin_state_up !== "boolean") {
        return validationFailure(
          active,
          "This pool routing policy or its rule list could not be verified.",
        );
      }
      const deletingFailedPolicy = value.action === "delete-failed-policy";
      // Octavia rejects nested rule deletion while the parent policy is in ERROR.
      if (deletingFailedPolicy) {
        if (
          policy.provisioning_status !== "ERROR" ||
          current.redirect_pool_id !== value.poolId
        ) {
          return conflict(
            active,
            "The failed policy changed. Refresh and try again.",
          );
        }
      } else if (policy.provisioning_status !== "ACTIVE") {
        return conflict(active);
      }
      if (
        value.action !== "set-enabled" &&
        !deletingFailedPolicy &&
        policy.admin_state_up
      ) {
        return conflict(
          active,
          "Disable the routing policy before changing or deleting it.",
        );
      }
      if (value.action === "delete-policy" && ruleIds.length) {
        return conflict(
          active,
          "Remove all routing rules before deleting their policy.",
        );
      }
      if (
        value.action === "add-rule" &&
        ruleIds.length >= L7_POLICY_MAX_RULES
      ) {
        return validationFailure(
          active,
          `A routing policy can have at most ${L7_POLICY_MAX_RULES} rules.`,
        );
      }
      if (
        ("sourceRule" in value && !ruleIds.includes(value.sourceRule.id)) ||
        ("sourceRules" in value &&
          (ruleIds.length !== value.sourceRules.length ||
            value.sourceRules.some(({ id }) => !ruleIds.includes(id))))
      ) {
        return conflict(
          active,
          "The routing rules changed. Refresh and try again.",
        );
      }
      const rules = await listOctaviaL7PolicyRules(
        policy.id,
        regionId,
        projectId,
      );
      const allowRuleError =
        deletingFailedPolicy ||
        value.action === "delete-rule" ||
        (value.action === "set-enabled" && !value.enabled);
      const snapshots = readL7RuleSet(policy, rules);
      if (
        !snapshots ||
        !rules.every(
          allowRuleError ? canChangeOctaviaListener : canChangeOctaviaListeners,
        )
      ) {
        return conflict(
          active,
          "The routing rules changed, are unsupported, or are still being provisioned. Refresh and try again.",
        );
      }
      if (
        ("sourceRule" in value &&
          !snapshots.some(
            ({ id, settings }) =>
              id === value.sourceRule.id &&
              sameL7RuleSettings(settings, value.sourceRule.settings),
          )) ||
        ("sourceRules" in value && !sameL7RuleSet(snapshots, value.sourceRules))
      )
        return conflict(
          active,
          "The routing rules changed. Refresh and try again.",
        );
      switch (value.action) {
        case "edit-policy": {
          if (!sameL7PoolPolicy(current, value.source)) return conflict(active);
          poolId = value.settings.redirect_pool_id;
          const { order } = value;
          if (order) {
            const latest = await listOctaviaListenerL7PolicyOrder(
              listener,
              regionId,
              projectId,
            );
            if (
              !latest ||
              latest.length !== order.before.length ||
              latest.some((id, index) => id !== order.before[index]) ||
              latest[policy.position - 1] !== policy.id
            ) {
              return conflict(
                active,
                "The listener's policy order changed or could not be verified. Refresh and try again.",
              );
            }
          }
          body = {
            l7policy: {
              ...value.settings,
              ...(order && order.position !== policy.position
                ? { position: order.position }
                : {}),
            },
          };
          break;
        }
        case "set-enabled":
          if (
            policy.admin_state_up === value.enabled ||
            current.redirect_pool_id !== value.poolId
          )
            return conflict(active);
          if (value.enabled) poolId = current.redirect_pool_id;
          body = { l7policy: { admin_state_up: value.enabled } };
          break;
        case "add-rule":
          path += "/rules";
          body = {
            rule: {
              ...value.settings,
              invert: false,
              admin_state_up: true,
            },
          };
          break;
        case "edit-rule":
          if (value.settings.type !== value.sourceRule.settings.type)
            return validationFailure(
              active,
              "Remove and re-add the rule to change what it matches.",
            );
          ruleId = value.sourceRule.id;
          path += `/rules/${ruleId}`;
          body = {
            rule: {
              compare_type: value.settings.compare_type,
              value: value.settings.value,
              ...(value.settings.type === "HEADER"
                ? { key: value.settings.key }
                : {}),
            },
          };
          break;
        case "delete-rule":
          ruleId = value.sourceRule.id;
          path += `/rules/${ruleId}`;
          break;
      }
    }
    if (poolId) {
      const pool = await getLoadBalancerPool(
        parentId,
        poolId,
        regionId,
        projectId,
      );
      if (!isL7HttpPool(pool))
        return conflict(
          active,
          "Select an Active HTTP pool on this load balancer.",
        );
    }
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(
        {
          ...mutationErrorForStatus(error.status, "read routing resources"),
          requestAttempted: false,
        },
        active,
      );
    }
    return mutationFailure(
      {
        code: "service-error",
        message:
          "Octavia routing settings could not be verified. Try again shortly.",
        retryable: true,
        requestAttempted: false,
      },
      active,
    );
  }

  const [method, actionLabel, successMessage] = operations[value.action];
  const isRule = value.action === "add-rule" || value.action === "edit-rule";
  const responseKey = isRule ? "rule" : "l7policy";
  return executeOpenStackMutation<{ id: string } | null>({
    serviceType: "load-balancer",
    serviceName: "octavia",
    scope: active,
    path,
    method,
    actionLabel,
    successMessage,
    apiVersion: `load-balancer ${OCTAVIA_BASELINE_MICROVERSION}`,
    ...(body ? { body } : {}),
    invalidates: [
      `/networking/load-balancers/${parentId}`,
      loadBalancerListenerPath(parentId, targetListener),
      "/quotas",
    ],
    transform: (payload) => {
      if (value.action === "delete-rule") return { id: value.sourceRule.id };
      if (value.action === "delete-policy" || value.action === "delete-failed-policy") return { id: value.policyId };
      const response = z
        .object({
          [responseKey]: z.object({
            id: idSchema,
            project_id: z.string(),
            listener_id: idSchema.optional(),
            l7policy_id: idSchema.optional(),
          }),
        })
        .safeParse(payload);
      const resource = response.success
        ? response.data[responseKey]
        : undefined;
      const expectedId = isRule ? ruleId : policyId;
      if (
        !resource ||
        (expectedId && resource.id !== expectedId) ||
        normalizeMutationProjectId(resource.project_id) !==
          normalizeMutationProjectId(projectId) ||
        (isRule
          ? resource.l7policy_id !== undefined &&
            resource.l7policy_id !== policyId
          : resource.listener_id !== targetListener)
      )
        throw new Error("Octavia returned an invalid routing resource");
      if (
        (value.action === "add-rule" || value.action === "edit-rule") &&
        value.settings.type === "HEADER"
      ) {
        const saved = z
          .object({
            rule: z.object({
              type: z.literal("HEADER"),
              compare_type: z.literal("EQUAL_TO"),
              key: z.string(),
              value: z.string(),
              invert: z.literal(false),
              admin_state_up: z.literal(true),
            }),
          })
          .safeParse(payload);
        if (
          !saved.success ||
          !sameL7RuleSettings(saved.data.rule, value.settings)
        )
          throw new Error("Octavia did not return the requested header rule");
      }
      return method === "POST" ? { id: resource.id } : null;
    },
  });
}
