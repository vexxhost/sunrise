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
import type { OperationObservation } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { normalizeManilaStatus } from "./manila-lifecycle";
import { MANILA_BASELINE_MICROVERSION, manilaMicroversion } from "./manila-microversions";
import { getShare, MANILA_SERVICE } from "./manila-server";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const receiptSchema = z.object({
  action: z.enum(["grant", "revoke"]),
  shareId: uuid,
  ruleId: uuid,
});
const accessList = z.object({
  access_list: z.array(z.object({ id: uuid, state: z.string(), share_id: uuid.optional() })),
});

export async function getManilaShareAccessStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationObservation>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Invalid share access receipt.", retryable: false,
  }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "share", active.regionId)) return mutationFailure({
    code: "service-unavailable", message: "Shared File System is unavailable.", retryable: false,
  }, active);

  const { shareId, ruleId, action } = parsed.data;
  try {
    const share = await getShare(shareId);
    if (share.id.toLowerCase() !== shareId || share.is_soft_deleted === true ||
        normalizeMutationProjectId(share.project_id) !== normalizeMutationProjectId(active.projectId))
      return mutationFailure({
        code: "not-found", message: "Could not verify the share in this project.", retryable: false,
      }, active);

    const query = new URLSearchParams({ share_id: shareId });
    const list = accessList.safeParse(await openstackRequest({
      ...MANILA_SERVICE,
      ...manilaMicroversion(MANILA_BASELINE_MICROVERSION),
      regionId: active.regionId!,
      path: `/${encodeURIComponent(active.projectId)}/share-access-rules?${query}`,
      errorMode: "throw",
    }));
    if (!list.success || list.data.access_list.some((rule) => rule.share_id && rule.share_id !== shareId))
      return mutationFailure({
        code: "invalid-response", message: "Could not verify access rules for this share.", retryable: false,
      }, active);

    const rule = list.data.access_list.find(({ id }) => id === ruleId);
    const state = normalizeManilaStatus(rule?.state);
    let data: OperationObservation = "pending";
    if (action === "grant" && state === "active") data = "succeeded";
    if (action === "grant" && state === "error") data = "failed";
    // A revoke can target a rule that was already in error. Only absence from a successful scoped list confirms removal.
    if (action === "revoke" && !rule) data = "succeeded";
    return mutationSuccess({ data, message: "Share access status checked.", scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const forbidden = error instanceof OpenStackRequestError && error.status === 403;
    return mutationFailure({
      code: forbidden ? "permission-denied" : "service-unavailable",
      message: "Could not verify share access.",
      retryable: !forbidden,
    }, active);
  }
}
