"use server";

import { redirect, RedirectType, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  type MutationResult,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { extensionSupport } from "./capabilities";
import {
  discoverNetworkCapabilities,
  NEUTRON_QOS_EXTENSION,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
} from "./capabilities-server";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronQosManagementRole, neutronResourceOwnedByProject } from "./neutron-access";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listQosPolicyChoices } from "./neutron-policy-resource-choices";
import { discoverQosRuleOptions } from "./neutron-qos-rule-capabilities";
import {
  qosPolicyRuleSchema,
  qosRuleAttributes,
  qosRuleChangeSchema,
  type QosRuleChange,
} from "./neutron-qos-rules";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceName: "neutron", serviceType: "network" } as const;
const path = "/v2.0/qos/policies";
const invalidates = ["/networking/qos-policies", "/networking/rbac-policies"];
const uuid = z.uuid().toLowerCase();
const policyResponse = z.object({
  policy: z.object({
    id: uuid,
    name: z.string().nullish().transform((name) => name ?? ""),
    description: z.string().nullish(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
    shared: z.boolean().optional(),
    is_default: z.boolean().optional(),
    revision_number: z.number().int().nonnegative().optional(),
    rules: z.array(qosPolicyRuleSchema).optional(),
  }),
});
const createInput = z.strictObject({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(255).optional(),
});
const updateInput = z.strictObject({
  changes: createInput.partial().refine(({ name, description }) => name !== undefined || description !== undefined),
  revision: z.number().int().nonnegative().optional(),
});

export type QosPolicyDetails = z.output<typeof policyResponse>["policy"];
export type CreateQosPolicyInput = z.input<typeof createInput>;
export type UpdateQosPolicyInput = z.input<typeof updateInput>;

async function readPolicy(regionId: string, id: string) {
  const data = await openstackRequest({
    ...service, regionId, path: `${path}/${id}`, errorMode: "throw",
  });
  const { policy } = policyResponse.parse(data);
  if (policy.id !== id) throw new OpenStackPayloadError("Unexpected QoS policy ID");
  return policy;
}

export async function getProjectQosPolicy(scope: NetworkSharingScope, id: string) {
  const parsed = uuid.safeParse(id);
  if (!parsed.success) throw new OpenStackRequestError(404, "QoS policy not found");
  const [choice] = await listQosPolicyChoices(scope, parsed.data);
  if (!choice) throw new OpenStackRequestError(404, "QoS policy not found in this project");
  const policy = await readPolicy(scope.regionId, parsed.data);
  const owner = choice.project_id ?? choice.tenant_id;
  if (!owner ||
    !neutronResourceOwnedByProject(choice, owner) ||
    !neutronResourceOwnedByProject(policy, owner)) {
    throw new OpenStackPayloadError("Could not verify the QoS policy owner");
  }
  return policy;
}

async function guardWrite(scope: NetworkSharingScope, action: string) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const { regionId, projectId } = guarded.context.scope;
  const fail = (status: 403 | 404) => ({
    ok: false as const,
    result: mutationFailure(mutationErrorForStatus(status, action), guarded.context.scope),
  });
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId))
    return fail(404);
  const { keystoneProjectRoles } = await getSession();
  if (!hasNeutronQosManagementRole(keystoneProjectRoles)) return fail(403);
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_QOS_EXTENSION, "QoS policies");
  if (support.status !== "supported")
    return {
      ok: false as const,
      result: mutationFailure(
        { code: "service-unavailable", message: support.message, retryable: support.status === "unknown" },
        guarded.context.scope,
      ),
    };
  return { ok: true as const, scope: { regionId, projectId }, capabilities };
}

export async function createQosPolicy(
  expected: NetworkSharingScope,
  input: CreateQosPolicyInput,
): Promise<MutationResult<QosPolicyDetails>> {
  const parsed = createInput.safeParse(input);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed",
      message: "Enter a policy name and keep the name and description to 255 characters each.",
      retryable: false,
    }, expected);
  const actionLabel = "create a QoS policy";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  // Neutron defaults to private and non-default without the privileged flags.
  return executeOpenStackMutation({
    ...service,
    scope,
    actionLabel,
    path,
    method: "POST",
    body: { policy: parsed.data },
    invalidates,
    successMessage: "QoS policy created.",
    transform: (data) => {
      const { policy } = policyResponse.parse(data);
      if (!neutronResourceOwnedByProject(policy, scope.projectId) || policy.shared || policy.is_default)
        throw new OpenStackPayloadError("Unexpected QoS policy ownership or access");
      return policy;
    },
  });
}

export async function updateQosPolicy(
  expected: NetworkSharingScope,
  id: string,
  input: UpdateQosPolicyInput,
): Promise<MutationResult<QosPolicyDetails>> {
  const parsed = updateInput.safeParse(input);
  const policyId = uuid.safeParse(id);
  if (!parsed.success || !policyId.success)
    return mutationFailure({
      code: "validation-failed", message: "Enter a valid policy name or description to update.", retryable: false,
    }, expected);

  const actionLabel = "edit this QoS policy";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope, capabilities } = guarded;
  const { changes, revision } = parsed.data;
  const conflict = (error = mutationErrorForStatus(412, actionLabel)) => mutationFailure({
    ...error,
    message: "This QoS policy changed while you were editing it. Refresh before saving again.",
  }, scope);

  try {
    const policy = await readPolicy(scope.regionId, policyId.data);
    if (!neutronResourceOwnedByProject(policy, scope.projectId))
      return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);

    if (revision !== undefined && policy.revision_number !== undefined && revision !== policy.revision_number)
      return conflict();
    const useRevision = revision !== undefined && policy.revision_number === revision &&
      extensionSupport(capabilities, NEUTRON_REVISION_IF_MATCH_EXTENSION, "Revision checks").status === "supported";
    const detailPath = `${path}/${policy.id}`;
    const result = await executeOpenStackMutation({
      ...service,
      scope,
      actionLabel,
      path: detailPath,
      method: "PUT",
      body: { policy: changes },
      ...(useRevision ? { headers: { "If-Match": `"revision_number=${revision}"` } } : {}),
      invalidates: [...invalidates, `/networking/qos-policies/${policy.id}`],
      successMessage: "QoS policy updated.",
      transform: (data) => {
        const { policy: updated } = policyResponse.parse(data);
        if (updated.id !== policy.id || !neutronResourceOwnedByProject(updated, scope.projectId))
          throw new OpenStackPayloadError("Unexpected QoS policy ID or ownership");
        return updated;
      },
    });
    return !result.ok && result.error.status === 412 ? conflict(result.error) : result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError)
      return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({
      code: "service-error", message: "Could not verify the QoS policy. Refresh before retrying.", retryable: true,
    }, scope);
  }
}

export async function deleteQosPolicy(
  expected: NetworkSharingScope,
  id: string,
  confirmation: string,
): Promise<MutationResult<null>> {
  const parsed = uuid.safeParse(id);
  const actionLabel = "delete this QoS policy";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const validation = (message: string) => mutationFailure(
    { code: "validation-failed", message, retryable: false }, scope,
  );
  if (!parsed.success) return validation("Choose a valid QoS policy.");
  try {
    const policy = await readPolicy(scope.regionId, parsed.data);
    if (!neutronResourceOwnedByProject(policy, scope.projectId))
      return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    if (policy.is_default) return validation("This is the project's default QoS policy.");
    if (confirmation !== (policy.name || policy.id))
      return validation("Enter the current QoS policy name exactly as shown.");
    const result = await executeOpenStackMutation({
      ...service,
      scope,
      actionLabel,
      path: `${path}/${policy.id}`,
      method: "DELETE",
      invalidates,
      successMessage: "QoS policy deleted.",
    });
    if (!result.ok && result.error.status === 409)
      return mutationFailure({
        ...result.error,
        message: "Neutron would not delete this QoS policy. Check for resources still using it.",
      }, scope);
    if (!result.ok) return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError)
      return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({
      code: "service-error", message: "Could not verify the QoS policy. Refresh before retrying.", retryable: true,
    }, scope);
  }

  // Return a fresh list instead of re-rendering the deleted policy on success.
  redirect("/networking/qos-policies", RedirectType.replace);
}

export async function changeQosPolicyRule(
  expected: NetworkSharingScope,
  policyId: string,
  change: QosRuleChange,
): Promise<MutationResult<null>> {
  const parsed = qosRuleChangeSchema.safeParse(change);
  const id = uuid.safeParse(policyId);
  const actionLabel = "change this QoS policy rule";
  const guarded = await guardWrite(expected, actionLabel);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded;
  const validation = (message: string) => mutationFailure(
    { code: "validation-failed", message, retryable: false }, scope,
  );
  if (!id.success || !parsed.success) return validation("Enter valid QoS policy rule settings.");

  const command = parsed.data;
  const type = command.kind === "delete" ? command.ruleType : command.rule.type;
  const noun = `${type}_rule`;
  const collection = `${path}/${id.data}/${noun}s`;
  try {
    const policy = await readPolicy(scope.regionId, id.data);
    if (!neutronResourceOwnedByProject(policy, scope.projectId))
      return mutationFailure(mutationErrorForStatus(403, actionLabel), scope);
    if (!policy.rules) return validation("Neutron did not report the current rules for this policy.");
    if (command.kind !== "create") {
      const rule = policy.rules.find(({ id }) => id === command.ruleId);
      if (rule?.type !== type)
        return validation("This rule no longer matches the selected QoS policy. Refresh and try again.");
    }

    let attributes;
    if (command.kind !== "delete") {
      const options = (await discoverQosRuleOptions(scope.regionId, guarded.capabilities)).find((option) => option.type === type);
      if (!options) return validation("This rule type is not available in the active region.");
      attributes = qosRuleAttributes(command.rule, options);
      if (!attributes) return validation("These rule values are not supported in the active region.");
    }
    const result = await executeOpenStackMutation({
      ...service,
      scope,
      actionLabel,
      path: command.kind === "create" ? collection : `${collection}/${command.ruleId}`,
      method: command.kind === "create" ? "POST" : command.kind === "update" ? "PUT" : "DELETE",
      ...(attributes ? { body: { [noun]: attributes } } : {}),
      invalidates: [`/networking/qos-policies/${id.data}`],
      successMessage: command.kind === "create" ? "QoS rule added."
        : command.kind === "update" ? "QoS rule updated." : "QoS rule deleted.",
      transform: (data) => {
        if (command.kind === "delete") return null;
        const { [noun]: row } = z.record(z.string(), z.unknown()).parse(data);
        const rule = qosPolicyRuleSchema.extend({ qos_policy_id: uuid.optional() }).parse(row);
        if (
          (command.kind === "update" && rule.id !== command.ruleId) ||
          (rule.qos_policy_id && rule.qos_policy_id !== id.data) ||
          (rule.type && rule.type !== type)
        ) throw new OpenStackPayloadError("Unexpected Neutron QoS rule response");
        return null;
      },
    });
    if (!result.ok && result.error.status === 409)
      return mutationFailure({
        ...result.error,
        message: "Neutron rejected the rule change. Check for conflicting rules or resources using this policy.",
      }, scope);
    return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError)
      return mutationFailure(mutationErrorForStatus(error.status, actionLabel), scope);
    return mutationFailure({
      code: "service-error", message: "Could not verify the QoS policy or its rule capabilities. Refresh before retrying.", retryable: true,
    }, scope);
  }
}
