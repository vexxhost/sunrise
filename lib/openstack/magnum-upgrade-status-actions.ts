"use server";

import { unstable_rethrow } from "next/navigation";
import {
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { guardMagnumMutationContext } from "./magnum-mutation-context";
import { getOwnedClusterStatus } from "./magnum-server";
import { magnumClusterId, magnumUpgradeTarget } from "./magnum-upgrade-receipt";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const receiptSchema = magnumUpgradeTarget.extend({ clusterId: magnumClusterId })
  .refine(({ previousTemplateId, targetTemplateId }) => previousTemplateId !== targetTemplateId);

export async function getMagnumUpgradeStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid cluster upgrade receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const { clusterId, previousTemplateId, targetTemplateId } = parsed.data;
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Cluster upgrade status checked.",
  });
  try {
    const cluster = await getOwnedClusterStatus(clusterId, active.regionId!, active.projectId);
    if (!cluster?.templateId || cluster.status?.startsWith("DELETE_")) return checked("unverified");
    // Magnum can set the target template before the rollout finishes.
    if (cluster.templateId === targetTemplateId) {
      if (cluster.status === "UPDATE_COMPLETE") return checked("succeeded");
      if (cluster.status === "UPDATE_FAILED") return checked("failed");
      return checked("pending");
    }
    return checked(cluster.templateId === previousTemplateId ? "pending" : "unverified");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 ? "authentication-required" : status === 403 ? "permission-denied"
        : status === 404 ? "not-found" : "service-unavailable",
      message: "Could not verify the cluster upgrade.",
      retryable: error instanceof OpenStackConnectionError || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
