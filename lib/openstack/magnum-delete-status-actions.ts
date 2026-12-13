"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { guardMagnumDeletionContext } from "./magnum-delete.server";
import {
  confirmClusterAbsent,
  confirmNodeGroupAbsent,
  getOwnedClusterDeletionDetail,
  getOwnedNodeGroupDeletionDetail,
} from "./magnum-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const receiptSchema = z.object({
  clusterId: z.uuid().toLowerCase(),
  canVerifyFailure: z.boolean(),
});
const nodeGroupReceiptSchema = receiptSchema.extend({ nodeGroupId: z.uuid().toLowerCase() });

function allowMissing(error: unknown) {
  if (error instanceof OpenStackRequestError && error.status === 404) return undefined;
  throw error;
}

async function checkMagnumDeleteStatus(
  scope: MutationScope,
  receipt: unknown,
  nodeGroup: boolean,
): Promise<MutationResult<OperationReadback>> {
  const parsed = (nodeGroup ? nodeGroupReceiptSchema : receiptSchema).safeParse(receipt);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid Kubernetes deletion receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMagnumDeletionContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const { clusterId, canVerifyFailure } = parsed.data;
  const nodeGroupId = "nodeGroupId" in parsed.data && typeof parsed.data.nodeGroupId === "string"
    ? parsed.data.nodeGroupId : undefined;
  const readCluster = () => getOwnedClusterDeletionDetail(clusterId, regionId, active.projectId).catch(allowMissing);
  const survivingParent = (cluster: Awaited<ReturnType<typeof readCluster>>) =>
    Boolean(cluster?.status && !cluster.status.startsWith("DELETE_"));
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Kubernetes deletion status checked.",
  });
  // A prior DELETE_FAILED may still be visible while a retry is queued.
  const phase = (status: string | null | undefined) =>
    checked(canVerifyFailure && status === "DELETE_FAILED" ? "failed" : "pending");
  try {
    const cluster = await readCluster();
    if (nodeGroupId) {
      if (!survivingParent(cluster)) return checked("unverified");
      const group = await getOwnedNodeGroupDeletionDetail(clusterId, nodeGroupId, regionId, active.projectId)
        .catch(allowMissing);
      if (group === null) return checked("unverified");
      if (group !== undefined) {
        if (canVerifyFailure && group.status === "DELETE_FAILED" && !survivingParent(await readCluster())) {
          return checked("unverified");
        }
        return phase(group.status);
      }
      if (!await confirmNodeGroupAbsent(clusterId, nodeGroupId, regionId)) return checked("pending");
      // Cluster deletion can cascade while we read the child inventory.
      return checked(survivingParent(await readCluster()) ? "succeeded" : "unverified");
    }
    if (cluster === undefined) {
      return checked(await confirmClusterAbsent(clusterId, regionId) ? "succeeded" : "pending");
    }
    if (cluster === null) return checked("unverified");
    return phase(cluster.status);
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 ? "authentication-required" : status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify Kubernetes deletion.",
      retryable: error instanceof OpenStackConnectionError || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}

export async function getMagnumClusterDeleteStatus(scope: MutationScope, receipt: unknown) {
  return checkMagnumDeleteStatus(scope, receipt, false);
}

export async function getMagnumNodeGroupDeleteStatus(scope: MutationScope, receipt: unknown) {
  return checkMagnumDeleteStatus(scope, receipt, true);
}
