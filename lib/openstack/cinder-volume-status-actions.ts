"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { BatchOperationObservation, OperationReadback } from "@/lib/operation-messages";
import { volumeDeleteBatchTargets } from "./cinder-deletion-receipts";
import { cinderDeletionOutcome, readCinderDeletionBatch, retryableDeletionRead } from "./cinder-deletion-readback";
import { cinderVolumeId, cinderVolumeIdentity, getCinderVolumeReadContext, matchesCinderVolume } from "./cinder-volume-read.server";
import { OpenStackRequestError } from "./request";
import { checkStorageResourceAbsence } from "./storage-resource-absence";

const volumeObservation = z.object({ volume: cinderVolumeIdentity });

export async function getCinderVolumeCreateStatus(
  scope: MutationScope,
  id: unknown,
) {
  return getVolumeStatus(scope, id, "creation");
}

export async function getCinderVolumeDeleteStatus(
  scope: MutationScope,
  id: unknown,
) {
  return getVolumeStatus(scope, id, "deletion");
}

export async function getCinderVolumeRestoreStatus(scope: MutationScope, id: unknown) {
  return getVolumeStatus(scope, id, "restore");
}

async function getVolumeStatus(
  scope: MutationScope,
  id: unknown,
  action: "creation" | "deletion" | "restore",
): Promise<MutationResult<OperationReadback>> {
  const requestedId = cinderVolumeId.safeParse(id);
  if (!requestedId.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid volume ID.",
        retryable: false,
      },
      scope,
    );
  }
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const deleting = action === "deletion";
  const message = `Volume ${action} status checked.`;
  try {
    let response: unknown;
    try {
      response = await read(`/${requestedId.data}`);
    } catch (error) {
      if (!deleting || !(error instanceof OpenStackRequestError) || error.status !== 404) throw error;
      const data = await checkStorageResourceAbsence(read, "volumes", requestedId.data, "marker");
      return mutationSuccess({ data, message, scope: active });
    }
    const { volume } = volumeObservation.parse(response);
    if (!matchesCinderVolume(volume, requestedId.data, active.projectId)) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the volume in this project.",
          retryable: false,
        },
        active,
      );
    }

    const { status } = volume;
    const data = deleting ? cinderDeletionOutcome(status)
      : status === "available" || status === "in-use" ? "succeeded"
        : status === "error" || (action === "restore" && status === "error_restoring") ? "failed"
          : action === "restore" && status !== "creating" && status !== "restoring-backup" ? "unverified" : "pending";
    return mutationSuccess({ data, message, scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure(
      {
        code: deleting && (status === 401 || status === 403) ? "permission-denied" : "service-unavailable",
        message: `Could not verify volume ${action} status.`,
        retryable: !deleting || status === 404 || retryableDeletionRead(error),
      },
      active,
    );
  }
}

export async function getCinderVolumeDeleteBatchStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<BatchOperationObservation[]>> {
  const parsed = volumeDeleteBatchTargets.safeParse(reference);
  if (!parsed.success || parsed.data.some(({ outcome }) => outcome)) return mutationFailure({
    code: "validation-failed", message: "Invalid volume deletion batch.", retryable: false,
  }, scope);
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const observations = await readCinderDeletionBatch("volumes", parsed.data, async ({ id }) => {
    const { volume } = volumeObservation.parse(await read(`/${id}`));
    return matchesCinderVolume(volume, id, active.projectId) ? cinderDeletionOutcome(volume.status) : "unverified";
  }, read);
  return mutationSuccess({ scope: active, data: observations, message: "Volume deletion batch checked." });
}
