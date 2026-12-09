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
import { getSession } from "@/lib/session";
import { executeOpenStackMutation } from "./mutations";
import { hasNeutronAdministratorRole, neutronResourceOwnedByProject } from "./neutron-access";
import { neutronCatalogNextMarker } from "./neutron-catalog-pagination";
import {
  networkProjectAccess,
  networkProjectPolicyActions,
  networkShareProjectId,
  type NetworkGrantChoice,
  type NetworkProjectAccess,
  type NetworkProjectShare,
  type NetworkProjectShares,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "./neutron-network-sharing";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const service = { serviceType: "network", serviceName: "neutron" } as const;
const policiesPath = "/v2.0/rbac-policies";
const networksPath = "/v2.0/networks";
const policyActions = networkProjectPolicyActions;
const uuid = z.uuid().toLowerCase();
const projectFields = {
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
};
const networkIdentity = z.object({
  id: uuid,
  ...projectFields,
  "router:external": z.boolean().optional(),
});
const networkSchema = z.object({ network: networkIdentity });
const grantCatalogSchema = z.object({
  networks: z.array(networkIdentity.extend({
    name: z.string().nullish(),
    "router:external": z.boolean().nullish(),
  })),
  networks_links: z.unknown().optional(),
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
  z.strictObject({
    kind: z.literal("retarget"),
    targetProjectId: networkShareProjectId,
    newTargetProjectId: networkShareProjectId,
    policyId: uuid,
  }),
]);

function sameProject(left: string, right: string) {
  return normalizeMutationProjectId(left) === normalizeMutationProjectId(right);
}

function read(scope: NetworkSharingScope, path: string) {
  return openstackRequest({
    ...service,
    regionId: scope.regionId,
    path,
    errorMode: "throw",
  });
}

async function assertNetworkOwner(
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
) {
  const payload = networkSchema.safeParse(await read(scope, `${networksPath}/${networkId}`));
  if (!payload.success || payload.data.network.id !== networkId) {
    throw new OpenStackPayloadError("Invalid Neutron network response");
  }
  if (!neutronResourceOwnedByProject(payload.data.network, scope.projectId)) {
    throw new OpenStackRequestError(403, "Network not owned by the active project");
  }
  if (access === "gateway" && payload.data.network["router:external"] === undefined) {
    throw new OpenStackRequestError(404, "External networking is unavailable");
  }
}

function policyShare(
  policy: z.infer<typeof policySchema>,
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
): NetworkProjectShare | null {
  if (
    policy.object_type !== "network" ||
    policy.object_id !== networkId ||
    policy.action !== policyActions[access] ||
    !neutronResourceOwnedByProject(policy, scope.projectId)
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

async function readShares(
  scope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess,
): Promise<NetworkProjectShares> {
  const query = new URLSearchParams({
    project_id: scope.projectId,
    object_type: "network",
    object_id: networkId,
    action: policyActions[access],
  });
  const payload = policiesSchema.parse(await read(scope, `${policiesPath}?${query}`));
  const shares = new Map<string, NetworkProjectShare>();
  let sharedWithAll = false;
  for (const policy of payload.rbac_policies) {
    const share = policyShare(policy, scope, networkId, access);
    if (!share) continue;
    if (share.targetProjectId === "*") sharedWithAll = true;
    else shares.set(share.id, share);
  }
  return { shares: [...shares.values()], sharedWithAll };
}

async function networkReadScope(expectedScope: NetworkSharingScope): Promise<NetworkSharingScope> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }
  return { projectId, regionId };
}

export async function listOwnedNetworkGrantChoices(expected: NetworkSharingScope): Promise<NetworkGrantChoice[]> {
  const scope = await networkReadScope(expected);
  const query = new URLSearchParams({ project_id: scope.projectId, limit: "100", sort_key: "id", sort_dir: "asc" });
  const choices = new Map<string, NetworkGrantChoice>();
  const seen = new Set<string>();
  for (let pageIndex = 0; pageIndex < 25; pageIndex++) {
    const page = grantCatalogSchema.parse(await read(scope, `${networksPath}?${query}`));
    for (const network of page.networks) {
      if (!neutronResourceOwnedByProject(network, scope.projectId)) continue;
      choices.set(network.id, {
        id: network.id,
        name: network.name?.trim() ?? "",
        project_id: scope.projectId,
        "router:external": network["router:external"] ?? undefined,
      });
    }
    const marker = neutronCatalogNextMarker(page.networks_links, networksPath, page.networks.at(-1)?.id);
    if (!marker) return [...choices.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (seen.has(marker)) throw new Error("Repeated Neutron network catalog marker.");
    seen.add(marker);
    query.set("marker", marker);
  }
  throw new Error("Neutron network catalog exceeded its page budget.");
}

export async function listNetworkProjectShares(
  expectedScope: NetworkSharingScope,
  networkId: string,
  access: NetworkProjectAccess = "shared",
): Promise<NetworkProjectShares> {
  const scope = await networkReadScope(expectedScope);
  const id = uuid.parse(networkId);
  const mode = networkProjectAccess.parse(access);
  await assertNetworkOwner(scope, id, mode);
  return readShares(scope, id, mode);
}

export async function changeNetworkProjectShare(
  expectedScope: NetworkSharingScope,
  networkId: string,
  input: NetworkProjectShareChange,
  access: NetworkProjectAccess = "shared",
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) return guarded.result;
  const { projectId, regionId } = guarded.context.scope;
  const id = uuid.safeParse(networkId);
  const change = changeSchema.safeParse(input);
  const mode = networkProjectAccess.safeParse(access);
  const validation = (message: string) => mutationFailure(
    { code: "validation-failed", message, retryable: false },
    guarded.context.scope,
  );
  if (!id.success || !change.success || !mode.success) {
    return validation("Choose a valid network, access type, and target project.");
  }
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    return mutationFailure(
      { code: "service-unavailable", message: "Networking is unavailable in this region.", retryable: false },
      guarded.context.scope,
    );
  }
  const scope = { projectId, regionId };
  const gateway = mode.data === "gateway";
  if (gateway && !hasNeutronAdministratorRole((await getSession()).keystoneProjectRoles)) {
    return mutationFailure(mutationErrorForStatus(403, "manage gateway access"), scope);
  }
  const command = change.data;
  if (sameProject(command.targetProjectId, projectId)) {
    return validation("Choose a project other than the network owner.");
  }
  const replacement = command.kind === "retarget"
    ? normalizeMutationProjectId(command.newTargetProjectId)
    : undefined;
  if (replacement && sameProject(replacement, projectId)) {
    return validation("Choose a project other than the network owner.");
  }
  if (replacement && sameProject(replacement, command.targetProjectId)) {
    return validation("Choose a different target project.");
  }
  const verb = command.kind === "retarget"
    ? "change the target project"
    : gateway
      ? (command.kind === "grant" ? "grant gateway access" : "revoke gateway access")
      : (command.kind === "grant" ? "share this network" : "revoke this network share");

  try {
    await assertNetworkOwner(scope, id.data, mode.data);
    const mutation = {
      ...service,
      scope,
      actionLabel: verb,
      invalidates: [
        "/networking/networks",
        "/networking/networks/shared",
        `/networking/networks/${id.data}`,
        "/networking/rbac-policies",
        ...(gateway ? ["/networking/routers", "/networking/floating-ips"] : []),
      ],
      transform: () => null,
    };
    const grantTarget = normalizeMutationProjectId(command.targetProjectId);
    const newTarget = command.kind === "grant" ? grantTarget : replacement;
    if (newTarget) {
      const { shares } = await readShares(scope, id.data, mode.data);
      if (shares.some((share) => sameProject(share.targetProjectId, newTarget))) {
        return validation(gateway
          ? "That project already has an explicit gateway grant."
          : "This network is already shared with that project.");
      }
    }
    if (command.kind === "grant") {
      return await executeOpenStackMutation({
        ...mutation,
        method: "POST",
        path: policiesPath,
        body: { rbac_policy: {
          object_type: "network",
          object_id: id.data,
          action: policyActions[mode.data],
          // target_tenant is the original wire field, retained by Neutron 2025.2.
          target_tenant: grantTarget,
        } },
        successMessage: gateway ? "Gateway access granted." : "Network shared.",
        transform: (payload) => {
          const { rbac_policy: created } = onePolicySchema.parse(payload);
          const share = policyShare(created, scope, id.data, mode.data);
          if (!share || !sameProject(share.targetProjectId, grantTarget)) {
            throw new OpenStackPayloadError("Unexpected Neutron RBAC create response");
          }
          return null;
        },
      });
    }

    const path = `${policiesPath}/${command.policyId}`;
    const { rbac_policy: policy } = onePolicySchema.parse(await read(scope, path));
    const share = policyShare(policy, scope, id.data, mode.data);
    if (
      share?.id !== command.policyId ||
      !sameProject(share.targetProjectId, command.targetProjectId)
    ) {
      return validation("This grant no longer matches the selected network and project. Refresh and try again.");
    }
    const result = replacement
      ? await executeOpenStackMutation({
          ...mutation,
          method: "PUT",
          path,
          body: { rbac_policy: { target_tenant: replacement } },
          successMessage: "Target project changed.",
          transform: (payload) => {
            const { rbac_policy: updated } = onePolicySchema.parse(payload);
            const updatedShare = policyShare(updated, scope, id.data, mode.data);
            if (updatedShare?.id !== command.policyId || !sameProject(updatedShare.targetProjectId, replacement)) {
              throw new OpenStackPayloadError("Unexpected Neutron RBAC update response");
            }
            return null;
          },
        })
      : await executeOpenStackMutation({
          ...mutation,
          method: "DELETE",
          path,
          successMessage: gateway ? "Gateway access revoked." : "Network sharing revoked.",
        });
    if (!result.ok && result.error.status === 409) {
      const blocked = replacement ? "Neutron blocked the target change." : "Neutron blocked revocation.";
      return mutationFailure({
        ...result.error,
        message: gateway
          ? `${blocked} Check for router gateways still using this network, then try again.`
          : `${blocked} Check whether the current target project still has ports on this network, then try again.`,
      }, scope);
    }
    return result;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, verb), scope);
    }
    return mutationFailure(
      {
        code: "service-error",
        message: gateway
          ? "Could not verify gateway access with Neutron. Refresh and try again."
          : "Could not verify network sharing with Neutron. Refresh and try again.",
        retryable: true,
      },
      scope,
    );
  }
}
