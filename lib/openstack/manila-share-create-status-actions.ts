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
import { getShare } from "./manila-server";
import { OpenStackRequestError } from "./request";

const shareId = z.uuid().toLowerCase();
const creationObservation = z.object({
  id: shareId,
  status: z.string(),
  project_id: z.string().nullish(),
});

export async function getManilaShareCreateStatus(
  scope: MutationScope,
  id: unknown,
): Promise<MutationResult<OperationObservation>> {
  const requestedId = shareId.safeParse(id);
  if (!requestedId.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid share ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "share", active.regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Shared File System is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  try {
    const share = creationObservation.parse(await getShare(requestedId.data));
    if (
      share.id !== requestedId.data ||
      normalizeMutationProjectId(share.project_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the share in this project.",
          retryable: false,
        },
        active,
      );
    }

    const status = normalizeManilaStatus(share.status);
    return mutationSuccess({
      data:
        status === "available"
          ? "succeeded"
          : status === "error"
            ? "failed"
            : "pending",
      message: "Share creation status checked.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    const forbidden =
      error instanceof OpenStackRequestError && error.status === 403;
    return mutationFailure(
      {
        code: forbidden ? "permission-denied" : "service-unavailable",
        message: "Could not verify share creation status.",
        retryable: !forbidden,
      },
      active,
    );
  }
}
