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
import { getCluster, getClusterNodeGroup } from "./magnum-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const uuid = z.uuid().toLowerCase();
const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("magnum-cluster-create"), id: uuid }),
  z.object({ kind: z.literal("magnum-node-group-create"), id: uuid, clusterId: uuid }),
]);
const status = z.string().nullish();
const clusterSchema = z.object({ uuid, project_id: z.string().min(1), status });
const nodeGroupSchema = z.object({
  uuid,
  cluster_id: uuid.nullish(),
  project_id: z.string().min(1).nullish(),
  status,
});

function creationReadback(status: string | null | undefined): OperationReadback {
  switch (status?.trim().toUpperCase()) {
    case "CREATE_COMPLETE":
      return "succeeded";
    case "CREATE_FAILED":
      return "failed";
    case undefined:
    case "":
    case "CREATE_IN_PROGRESS":
      return "pending";
    default:
      return "unverified";
  }
}

export async function getMagnumCreateStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = targetSchema.safeParse(reference);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid Kubernetes creation receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "container-infra", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Kubernetes is unavailable in this region.", retryable: false,
    }, active);

  const target = parsed.data;
  const clusterId = target.kind === "magnum-cluster-create" ? target.id : target.clusterId;
  const owner = normalizeMutationProjectId(active.projectId);
  const unverified = () => mutationFailure({
    code: "not-found", message: "Could not verify this Kubernetes resource in the active project.", retryable: false,
  }, active);
  try {
    const cluster = clusterSchema.safeParse(await getCluster(clusterId, regionId)).data;
    if (!cluster || cluster.uuid !== clusterId || normalizeMutationProjectId(cluster.project_id) !== owner)
      return unverified();
    let data: OperationReadback;
    if (target.kind === "magnum-node-group-create") {
      if (cluster.status?.trim().toUpperCase().startsWith("DELETE_")) {
        data = "unverified";
      } else {
        // The API scopes this UUID lookup to the verified parent. Some Magnum
        // versions omit the parent and project fields in their detail response.
        const group = nodeGroupSchema.safeParse(await getClusterNodeGroup(clusterId, target.id, regionId)).data;
        if (!group || group.uuid !== target.id ||
            (group.cluster_id != null && group.cluster_id !== clusterId) ||
            (group.project_id != null && normalizeMutationProjectId(group.project_id) !== owner))
          return unverified();
        data = creationReadback(group.status);
      }
    } else {
      data = creationReadback(cluster.status);
    }
    return mutationSuccess({ scope: active, data, message: "Kubernetes creation status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify Kubernetes creation status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
