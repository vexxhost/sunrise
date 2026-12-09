"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { executeOpenStackMutation } from "./mutations";
import {
  networkShareProjectId,
  type NetworkProjectShare,
  type NetworkProjectShares,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "./neutron-network-sharing";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceType: "network", serviceName: "neutron" } as const;
const policiesPath = "/v2.0/rbac-policies";
const action = "access_as_shared";
const uuid = z.uuid().toLowerCase();
const projectFields = {
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
};
const networkSchema = z.object({
  network: z.object({ id: uuid, ...projectFields }),
});
const policySchema = z.object({
  id: uuid,
  object_id: uuid,
  object_type: z.string(),
  action: z.string(),
  ...projectFields,
  target_project: z.string().nullish(),
  target_tenant: z.string().nullish(),
});
const policiesSchema = z.object({ rbac_policies: z.array(policySchema) });
const onePolicySchema = z.object({ rbac_policy: policySchema });
const changeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("grant"), targetProjectId: networkShareProjectId }),
  z.strictObject({
    kind: z.literal("revoke"),
    targetProjectId: networkShareProjectId,
    policyId: uuid,
  }),
]);

function sameProject(left: string, right: string) {
  return normalizeMutationProjectId(left) === normalizeMutationProjectId(right);
}

function ownsResource(
  resource: { project_id?: string | null; tenant_id?: string | null },
  projectId: string,
) {
  const ids = [resource.project_id, resource.tenant_id].filter((id) => id != null);
  return ids.length > 0 && ids.every((id) => id && sameProject(id, projectId));
}

function read(scope: NetworkSharingScope, path: string) {
  return openstackRequest({
    ...service,
    regionId: scope.regionId,
    path,
    errorMode: "throw",
  });
}

async function assertNetworkOwner(scope: NetworkSharingScope, networkId: string) {
  const payload = networkSchema.safeParse(await read(scope, `/v2.0/networks/${networkId}`));
  if (!payload.success || payload.data.network.id !== networkId) {
    throw new OpenStackPayloadError("Invalid Neutron network response");
  }
  if (!ownsResource(payload.data.network, scope.projectId)) {
    throw new OpenStackRequestError(403, "Network not owned by the active project");
  }
}

function policyShare(
  policy: z.infer<typeof policySchema>,
  scope: NetworkSharingScope,
  networkId: string,
): NetworkProjectShare | null {
  if (
    policy.object_type !== "network" ||
    policy.object_id !== networkId ||
    policy.action !== action ||
    !ownsResource(policy, scope.projectId)
  ) return null;
  const { target_project, target_tenant } = policy;
  const target = target_project ?? target_tenant;
  if (
    !target ||
    (target_project != null && target_tenant != null && !sameProject(target_project, target_tenant))
  ) {
    throw new OpenStackPayloadError("Invalid Neutron RBAC target");
  }
  return { id: policy.id, targetProjectId: target };
}

async function readShares(scope: NetworkSharingScope, networkId: string): Promise<NetworkProjectShares> {
  const query = new URLSearchParams({
    project_id: scope.projectId,
    object_type: "network",
    object_id: networkId,
    action,
  });
  const payload = policiesSchema.parse(await read(scope, `${policiesPath}?${query}`));
  const shares = new Map<string, NetworkProjectShare>();
  let sharedWithAll = false;
  for (const policy of payload.rbac_policies) {
    const share = policyShare(policy, scope, networkId);
    if (!share) continue;
    if (share.targetProjectId === "*") sharedWithAll = true;
    else shares.set(share.id, share);
  }
  return { shares: [...shares.values()], sharedWithAll };
}

export async function listNetworkProjectShares(
  expectedScope: NetworkSharingScope,
  networkId: string,
): Promise<NetworkProjectShares> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }
  const scope = { projectId, regionId };
  const id = uuid.parse(networkId);
  await assertNetworkOwner(scope, id);
  return readShares(scope, id);
}

export async function changeNetworkProjectShare(
  expectedScope: NetworkSharingScope,
  networkId: string,
  input: NetworkProjectShareChange,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) return guarded.result;
  const { projectId, regionId } = guarded.context.scope;
  const id = uuid.safeParse(networkId);
  const change = changeSchema.safeParse(input);
  const validation = (message: string) => mutationFailure(
    { code: "validation-failed", message, retryable: false },
    guarded.context.scope,
  );
  if (!id.success || !change.success) return validation("Choose a valid network and target project.");
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    return mutationFailure(
      { code: "service-unavailable", message: "Networking is unavailable in this region.", retryable: false },
      guarded.context.scope,
    );
  }
  const scope = { projectId, regionId };
  const command = change.data;
  if (sameProject(command.targetProjectId, projectId)) {
    return validation("Choose a project other than the network owner.");
  }
  const verb = command.kind === "grant" ? "share this network" : "revoke this network share";

  try {
    await assertNetworkOwner(scope, id.data);
    const mutation = {
      ...service,
      scope,
      actionLabel: verb,
      invalidates: ["/networking/networks", `/networking/networks/${id.data}`],
      transform: () => null,
    };
    if (command.kind === "grant") {
      const { shares } = await readShares(scope, id.data);
      if (shares.some((share) => sameProject(share.targetProjectId, command.targetProjectId))) {
        return validation("This network is already shared with that project.");
      }
      return await executeOpenStackMutation({
        ...mutation,
        method: "POST",
        path: policiesPath,
        body: { rbac_policy: {
          object_type: "network",
          object_id: id.data,
          action,
          // target_tenant is the original wire field, retained by Neutron 2025.2.
          target_tenant: command.targetProjectId,
        } },
        successMessage: "Network shared.",
      });
    }

    const path = `${policiesPath}/${command.policyId}`;
    const { rbac_policy: policy } = onePolicySchema.parse(await read(scope, path));
    const share = policyShare(policy, scope, id.data);
    if (
      share?.id !== command.policyId ||
      !sameProject(share.targetProjectId, command.targetProjectId)
    ) {
      return validation("This grant no longer matches the selected network and project. Refresh and try again.");
    }
    const result = await executeOpenStackMutation({
      ...mutation,
      method: "DELETE",
      path,
      successMessage: "Network sharing revoked.",
    });
    if (!result.ok && result.error.status === 409) {
      return mutationFailure({
        ...result.error,
        message: "Neutron blocked revocation. Check whether the target project still has ports on this network, then try again.",
      }, scope);
    }
    return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, verb), scope);
    }
    return mutationFailure(
      { code: "service-error", message: "Could not verify network sharing with Neutron. Refresh and try again.", retryable: true },
      scope,
    );
  }
}
