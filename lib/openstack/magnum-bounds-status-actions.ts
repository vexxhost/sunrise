"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationFailure, mutationSuccess, type MutationResult, type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { magnumBoundsTarget } from "./magnum-bounds-receipt";
import { guardMagnumMutationContext } from "./magnum-mutation-context";
import { getOwnedClusterStatus, getOwnedNodeGroupStatus } from "./magnum-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const receiptSchema = magnumBoundsTarget.extend({ nodeGroupId: z.uuid().toLowerCase() })
  .refine(({ minNodeCount, maxNodeCount }) => minNodeCount <= maxNodeCount);

export async function getMagnumBoundsStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid node group limits receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMagnumMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const { clusterId, nodeGroupId, minNodeCount, maxNodeCount } = parsed.data;
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Node group limits checked.",
  });
  try {
    const cluster = await getOwnedClusterStatus(clusterId, regionId, active.projectId);
    if (!cluster?.status || cluster.status.startsWith("DELETE_")) return checked("unverified");
    const group = await getOwnedNodeGroupStatus(clusterId, nodeGroupId, regionId, active.projectId);
    if (!group || group.role === "master" || group.status?.startsWith("DELETE_")) return checked("unverified");
    // This verifies the saved Magnum range, not observed replica count or workload health.
    return checked(group.minNodeCount === minNodeCount && group.maxNodeCount === maxNodeCount ? "succeeded" : "pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 ? "authentication-required" : status === 403 ? "permission-denied"
        : status === 404 ? "not-found" : "service-unavailable",
      message: "Could not verify the node group limits.",
      retryable: error instanceof OpenStackConnectionError || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
