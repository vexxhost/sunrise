"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { confirmClusterAbsent, getOwnedClusterDeletionDetail } from "./magnum-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const receiptSchema = z.object({
  clusterId: z.uuid().toLowerCase(),
  canVerifyFailure: z.boolean(),
});

export async function getMagnumClusterDeleteStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed", message: "Invalid cluster deletion receipt.", retryable: false,
    }, scope);
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "container-infra", regionId)) {
    return mutationFailure({
      code: "service-unavailable", message: "Kubernetes is unavailable in this region.", retryable: false,
    }, active);
  }

  const { clusterId, canVerifyFailure } = parsed.data;
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Cluster deletion status checked.",
  });
  try {
    const cluster = await getOwnedClusterDeletionDetail(clusterId, regionId, active.projectId)
      .catch((error: unknown) => {
        if (error instanceof OpenStackRequestError && error.status === 404) return undefined;
        throw error;
      });
    if (cluster === undefined) {
      return checked(await confirmClusterAbsent(clusterId, regionId) ? "succeeded" : "pending");
    }
    if (cluster === null) return checked("unverified");
    // A prior DELETE_FAILED may still be visible while a retry is queued.
    return checked(canVerifyFailure && cluster.status === "DELETE_FAILED" ? "failed" : "pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 ? "authentication-required" : status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify cluster deletion.",
      retryable: error instanceof OpenStackConnectionError || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
