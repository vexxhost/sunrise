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
import type { BatchOperationObservation, OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { volumeDeleteBatchTargets, volumeDeleteReceipt } from "./cinder-deletion-receipts";
import { cinderDeletionOutcome, readCinderDeletionBatch, retryableDeletionRead } from "./cinder-deletion-readback";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { checkStorageResourceAbsence } from "./storage-resource-absence";

const volumeId = volumeDeleteReceipt.shape.id;
const volumeObservation = z.object({
  volume: z.object({
    id: volumeId,
    status: z.string(),
    "os-vol-tenant-attr:tenant_id": z.string().nullish(),
  }),
});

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

async function getVolumeStatus(
  scope: MutationScope,
  id: unknown,
  action: "creation" | "deletion",
): Promise<MutationResult<OperationReadback>> {
  const requestedId = volumeId.safeParse(id);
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
  const context = await getVolumeReadContext(scope);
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
    if (!matchesVolume(volume, requestedId.data, active.projectId)) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the volume in this project.",
          retryable: false,
        },
        active,
      );
    }

    const data = deleting
      ? cinderDeletionOutcome(volume.status)
      : volume.status === "error" ? "failed"
        : volume.status === "available" || volume.status === "in-use" ? "succeeded" : "pending";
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

async function getVolumeReadContext(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return { ok: false as const, result: mutationFailure({
      code: "service-unavailable", message: "Block Storage is unavailable.", retryable: false,
    }, active) };
  }
  const read = (suffix: string) => openstackRequest<unknown>({
    regionId, serviceType: "volumev3", serviceName: "cinder", apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
    path: `/volumes${suffix}`, errorMode: "throw",
  });
  return { ok: true as const, active, read };
}

function matchesVolume(volume: z.output<typeof volumeObservation>["volume"], id: string, projectId: string) {
  return volume.id === id && normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]) ===
    normalizeMutationProjectId(projectId);
}

export async function getCinderVolumeDeleteBatchStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<BatchOperationObservation[]>> {
  const parsed = volumeDeleteBatchTargets.safeParse(reference);
  if (!parsed.success || parsed.data.some(({ outcome }) => outcome)) return mutationFailure({
    code: "validation-failed", message: "Invalid volume deletion batch.", retryable: false,
  }, scope);
  const context = await getVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const observations = await readCinderDeletionBatch("volumes", parsed.data, async ({ id }) => {
    const { volume } = volumeObservation.parse(await read(`/${id}`));
    return matchesVolume(volume, id, active.projectId) ? cinderDeletionOutcome(volume.status) : "unverified";
  }, read);
  return mutationSuccess({ scope: active, data: observations, message: "Volume deletion batch checked." });
}
