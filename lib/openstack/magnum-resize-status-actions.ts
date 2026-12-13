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
import { guardMagnumMutationContext } from "./magnum-mutation-context";
import { magnumResizeTarget } from "./magnum-resize-receipt";
import { getOwnedClusterStatus, getOwnedNodeGroupStatus } from "./magnum-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const receiptSchema = magnumResizeTarget.extend({ nodeGroupId: z.uuid().toLowerCase() })
  .refine(({ previousNodeCount, nodeCount }) => previousNodeCount !== nodeCount);

export async function getMagnumResizeStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid node group resize receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const { clusterId, nodeGroupId, previousNodeCount, nodeCount, canVerifyFailure } = parsed.data;
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Node group resize status checked.",
  });
  try {
    const cluster = await getOwnedClusterStatus(clusterId, regionId, active.projectId);
    if (!cluster?.status || cluster.status.startsWith("DELETE_")) return checked("unverified");
    const group = await getOwnedNodeGroupStatus(clusterId, nodeGroupId, regionId, active.projectId);
    if (!group || group.nodeCount === undefined || group.status?.startsWith("DELETE_") ||
        (cluster.autoScalingEnabled && group.role !== "master")) {
      return checked("unverified");
    }

    // Magnum records desired capacity before the driver finishes, and restores
    // the old count if starting the resize fails.
    const onTarget = group.nodeCount === nodeCount;
    const onPrevious = group.nodeCount === previousNodeCount;
    if (group.status === "UPDATE_COMPLETE") {
      return checked(onTarget ? "succeeded" : onPrevious ? "pending" : "unverified");
    }
    if (group.status === "UPDATE_FAILED") {
      if (!onTarget && !onPrevious) return checked("unverified");
      if (canVerifyFailure) return checked("failed");
    }
    return checked("pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 ? "authentication-required" : status === 403 ? "permission-denied"
        : status === 404 ? "not-found" : "service-unavailable",
      message: "Could not verify the node group resize.",
      retryable: error instanceof OpenStackConnectionError || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
