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
import { volumeDeleteBatchTargets, volumeDeleteReceipt } from "./cinder-volume-delete-receipts";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { checkStorageResourceAbsence, checkStorageResourcesAbsence } from "./storage-resource-absence";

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
      ? deletionOutcome(volume.status)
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
        retryable: !deleting || status === 404 || retryableRead(error),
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

function deletionOutcome(status: string) {
  return status === "error_deleting" ? "failed" : status === "deleted" ? "succeeded" : "pending";
}

function retryableRead(error: unknown) {
  const status = error instanceof OpenStackRequestError ? error.status : undefined;
  return error instanceof OpenStackConnectionError || status === 408 || status === 429 ||
    (status !== undefined && status >= 500);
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
  const observations: BatchOperationObservation[] = [];
  const missing: typeof parsed.data = [];
  const concurrency = 5;
  for (let index = 0; index < parsed.data.length; index += concurrency) {
    await Promise.all(parsed.data.slice(index, index + concurrency).map(async (target) => {
      try {
        const { volume } = volumeObservation.parse(await read(`/${target.id}`));
        const outcome = matchesVolume(volume, target.id, active.projectId) ? deletionOutcome(volume.status) : "unverified";
        if (outcome !== "pending") observations.push({ ...target, outcome });
      } catch (error) {
        unstable_rethrow(error);
        if (error instanceof OpenStackRequestError && error.status === 404) missing.push(target);
        else if (!retryableRead(error)) observations.push({ ...target, outcome: "unverified" });
      }
    }));
  }
  if (missing.length) {
    try {
      const results = await checkStorageResourcesAbsence(read, "volumes", missing.map(({ id }) => id), "marker");
      for (const target of missing) {
        const outcome = results.get(target.id);
        if (outcome && outcome !== "pending") observations.push({ ...target, outcome });
      }
    } catch (error) {
      unstable_rethrow(error);
      const status = error instanceof OpenStackRequestError ? error.status : undefined;
      if (status !== 404 && !retryableRead(error)) {
        observations.push(...missing.map((target) => ({ ...target, outcome: "unverified" as const })));
      }
    }
  }
  return mutationSuccess({ scope: active, data: observations, message: "Volume deletion batch checked." });
}
