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
import { manilaRecycleBinSupport } from "./capabilities-server";
import { retryableDeletionRead } from "./cinder-deletion-readback";
import { canDeleteShare, normalizeManilaStatus } from "./manila-lifecycle";
import { manilaMicroversion } from "./manila-microversions";
import { MANILA_SERVICE } from "./manila-server";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const target = z.object({ id: uuid, action: z.enum(["recycle", "restore"]) });
const response = z.object({
  share: z.object({ id: uuid, project_id: z.string().min(1), status: z.string(), is_soft_deleted: z.boolean() }),
});
const deleting = new Set(["deleted", "deleting", "deferred_deleting", "error_deleting", "error_deferred_deleting"]);

export async function getManilaShareRecycleStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = target.safeParse(reference);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Invalid share recycle bin reference.", retryable: false,
  }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "share", regionId)) return mutationFailure({
    code: "service-unavailable", message: "Shared File Systems is unavailable.", retryable: false,
  }, active);

  const { id, action } = parsed.data;
  try {
    const support = await manilaRecycleBinSupport(regionId);
    if (support.status !== "supported" || !support.requestedMicroversion) return mutationFailure({
      code: "service-unavailable", message: "Could not verify recycle bin support.",
      retryable: support.status === "unknown",
    }, active);
    const result = await openstackRequest<unknown>({
      ...MANILA_SERVICE,
      ...manilaMicroversion(support.requestedMicroversion),
      regionId,
      path: `/${encodeURIComponent(active.projectId)}/shares/${id}`,
      errorMode: "throw",
    });
    const observed = response.safeParse(result).data?.share;
    if (!observed || observed.id !== id ||
        normalizeMutationProjectId(observed.project_id) !== normalizeMutationProjectId(active.projectId))
      return mutationFailure({
        code: "not-found", message: "Could not verify the share in this project.", retryable: false,
      }, active);

    // Error is a valid pre-existing share state, not evidence that the move or restore failed.
    const data = deleting.has(normalizeManilaStatus(observed.status)) ? "unverified"
      : canDeleteShare(observed) && observed.is_soft_deleted === (action === "recycle") ? "succeeded"
      : "pending";
    return mutationSuccess({ scope: active, data, message: "Share recycle bin status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify the share recycle bin state.",
      retryable: status === 404 || retryableDeletionRead(error),
    }, active);
  }
}
