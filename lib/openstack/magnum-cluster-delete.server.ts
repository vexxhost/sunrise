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
import { getOwnedClusterDeletionDetail } from "./magnum-server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";

export type MagnumClusterDeleteReceipt = {
  clusterId: string;
  canVerifyFailure: boolean;
};

export async function deleteMagnumCluster(
  scope: MutationScope,
  id: string,
): Promise<MutationResult<MagnumClusterDeleteReceipt>> {
  const parsedId = z.uuid().toLowerCase().safeParse(id);
  if (!parsedId.success) {
    return mutationFailure({
      code: "validation-failed", message: "Select a valid cluster.", retryable: false,
    }, scope);
  }
  const clusterId = parsedId.data;
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "container-infra", active.regionId)) {
    return mutationFailure({
      code: "service-unavailable", message: "Kubernetes is unavailable in this region.", retryable: false,
    }, active);
  }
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
