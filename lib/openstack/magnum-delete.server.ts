import "server-only";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { MAGNUM_BASELINE_API_VERSION } from "./magnum-microversions";
import { getOwnedClusterDeletionDetail, getOwnedNodeGroupDeletionDetail } from "./magnum-server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";

export type MagnumClusterDeleteReceipt = {
  clusterId: string;
  canVerifyFailure: boolean;
};
export type MagnumNodeGroupDeleteReceipt = MagnumClusterDeleteReceipt & { nodeGroupId: string };
const uuid = z.uuid().toLowerCase();

export async function guardMagnumDeletionContext(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "container-infra", active.regionId)) {
    return {
      ok: false,
      result: mutationFailure({
        code: "service-unavailable", message: "Kubernetes is unavailable in this region.", retryable: false,
      }, active),
    } as const;
  }
  return guarded;
}

export async function deleteMagnumCluster(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<MagnumClusterDeleteReceipt>> {
  const parsedId = uuid.safeParse(id);
  if (!parsedId.success) {
    return mutationFailure({
      code: "validation-failed", message: "Select a valid cluster.", retryable: false,
    }, scope);
  }
  const clusterId = parsedId.data;
  const guarded = await guardMagnumDeletionContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  let cluster;
  try {
    cluster = await getOwnedClusterDeletionDetail(clusterId, active.regionId!, active.projectId);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, "verify this cluster"), active);
    }
    return mutationFailure({
      code: "service-error", message: "Could not verify the cluster before deletion. Refresh and try again.", retryable: true,
    }, active);
  }
  if (!cluster) {
    return mutationFailure({
      code: "not-found", message: "This cluster is not available in the active project.", retryable: false,
    }, active);
  }
  const canVerifyFailure = Boolean(cluster.status && !cluster.status.startsWith("DELETE_"));
  return executeOpenStackMutation({
    actionLabel: "delete this Kubernetes cluster",
    scope: active,
    serviceType: "container-infra",
    serviceName: "magnum",
    path: `/clusters/${clusterId}`,
    method: "DELETE",
    removedResource: { kind: "cluster", id: clusterId },
    apiVersion: MAGNUM_BASELINE_API_VERSION,
    invalidates: ["/", "/kubernetes", "/kubernetes/clusters"],
    successMessage: "Cluster deletion started.",
    transform: (_, status) => {
      if (status !== 204) throw new Error("Magnum did not acknowledge cluster deletion");
      return { clusterId, canVerifyFailure };
    },
  });
}

export async function deleteMagnumNodeGroup(
  scope: MutationScope, clusterId: string, nodeGroupId: string,
): Promise<MutationResult<MagnumNodeGroupDeleteReceipt>> {
  const parsed = z.tuple([uuid, uuid]).safeParse([clusterId, nodeGroupId]);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Select a valid cluster and node group.", retryable: false,
    }, scope);
  }
  const [parent, id] = parsed.data;
  const guarded = await guardMagnumDeletionContext(scope);
  if (!guarded.ok) return guarded.result;

  const active = guarded.context.scope;
  const regionId = active.regionId!;
  let nodeGroup;
  try {
    const cluster = await getOwnedClusterDeletionDetail(parent, regionId, active.projectId);
    if (!cluster) {
      return mutationFailure({
        code: "not-found", message: "This cluster is not available in the active project.", retryable: false,
      }, active);
    }
    if (!cluster.status || cluster.status.startsWith("DELETE_")) {
      return mutationFailure({
        code: "conflict", message: "Review the cluster status before deleting a node group.", retryable: true,
      }, active);
    }
    nodeGroup = await getOwnedNodeGroupDeletionDetail(parent, id, regionId, active.projectId);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, "verify this node group"), active);
    }
    return mutationFailure({
      code: "service-error", message: "Could not verify the node group before deletion. Refresh and try again.", retryable: true,
    }, active);
  }
  if (!nodeGroup) {
    return mutationFailure({
      code: "not-found", message: "This node group is not available in the cluster.", retryable: false,
    }, active);
  }
  if (nodeGroup.is_default !== false || nodeGroup.role === "master") {
    return mutationFailure({
      code: "validation-failed", message: "Only non-default worker node groups can be deleted.", retryable: false,
    }, active);
  }

  const canVerifyFailure = Boolean(nodeGroup.status && !nodeGroup.status.startsWith("DELETE_"));
  return executeOpenStackMutation({
    actionLabel: "delete this Kubernetes node group",
    scope: active,
    serviceType: "container-infra",
    serviceName: "magnum",
    path: `/clusters/${parent}/nodegroups/${id}`,
    method: "DELETE",
    apiVersion: MAGNUM_BASELINE_API_VERSION,
    successMessage: "Node group deletion started.",
    transform: (_, status) => {
      if (status !== 204) throw new Error("Magnum did not acknowledge node group deletion");
      return { clusterId: parent, nodeGroupId: id, canVerifyFailure };
    },
  });
}
