"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, type MutationResult, type MutationScope } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { cinderVolumeExtendTarget, cinderVolumeSize, type CinderVolumeExtendReceipt } from "./cinder-volume-extend-receipt";
import { cinderVolumeId, cinderVolumeIdentity, cinderVolumeService, getCinderVolumeReadContext, matchesCinderVolume } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { canExtendVolume } from "./storage-lifecycle";

const request = cinderVolumeExtendTarget.extend({ id: cinderVolumeId }).refine(
  ({ previousSize, size }) => size > previousSize,
);
const sizeFields = cinderVolumeIdentity.extend({ size: cinderVolumeSize });
const observation = z.object({ volume: sizeFields });
const preflight = z.object({
  volume: sizeFields.extend({ attachments: z.array(z.unknown()), name: z.string().max(255).nullish() }),
});

function invalidSize(scope: MutationScope) {
  return mutationFailure({
    code: "validation-failed", message: "Enter a whole number greater than the current size.", retryable: false,
  }, scope);
}

function unknownVolume(scope: MutationScope) {
  return mutationFailure({
    code: "not-found", message: "Could not verify the volume in this project.", retryable: false,
  }, scope);
}

function readFailure(error: unknown, scope: MutationScope) {
  unstable_rethrow(error);
  return mutationFailure(error instanceof OpenStackRequestError
    ? mutationErrorForStatus(error.status, "verify this volume")
    : {
      code: "service-unavailable", message: "Could not verify this volume.", retryable: error instanceof OpenStackConnectionError,
    }, scope);
}

export async function extendCinderVolume(
  scope: MutationScope, input: unknown,
): Promise<MutationResult<CinderVolumeExtendReceipt>> {
  const parsed = request.safeParse(input);
  if (!parsed.success) return invalidSize(scope);
  const { id, previousSize, size } = parsed.data;
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  let observed;
  try {
    observed = preflight.safeParse(await read(`/${id}`));
  } catch (error) {
    return readFailure(error, active);
  }
  if (!observed.success || !matchesCinderVolume(observed.data.volume, id, active.projectId)) return unknownVolume(active);
  const { volume } = observed.data;
  if (!canExtendVolume(volume) || volume.size !== previousSize) {
    return mutationFailure({
      code: "conflict",
      message: volume.size !== previousSize ? "The size changed. Refresh the volume and review its size before extending it."
        : "Only available, detached volumes can be extended here.",
      retryable: true,
    }, active);
  }

  return executeOpenStackMutation({
    ...cinderVolumeService,
    scope: active,
    actionLabel: "extend this volume",
    method: "POST",
    path: `/volumes/${id}/action`,
    body: { "os-extend": { new_size: size } },
    invalidates: ["/compute/volumes", `/compute/volumes/${id}`],
    successMessage: "Volume extension requested.",
    transform: (_, status) => {
      if (status !== 202) throw new Error("Cinder did not acknowledge the volume extension");
      return { id, name: volume.name?.trim() || "Unnamed volume", previousSize, size };
    },
  });
}

export async function getCinderVolumeExtendStatus(
  scope: MutationScope, input: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = request.safeParse(input);
  if (!parsed.success) return invalidSize(scope);
  const { id, previousSize, size } = parsed.data;
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  try {
    const observed = observation.safeParse(await read(`/${id}`));
    if (!observed.success || !matchesCinderVolume(observed.data.volume, id, active.projectId)) return unknownVolume(active);
    const volume = observed.data.volume;
    const settled = volume.status === "available" || volume.status === "in-use";
    const data: OperationReadback = settled && volume.size === size ? "succeeded"
      : volume.status === "error_extending" && volume.size === previousSize ? "failed"
      : volume.status === "extending" ? "pending"
      : volume.status === "available" && volume.size === previousSize ? "pending"
      : "unverified";
    return mutationSuccess({ data, scope: active, message: "Volume extension status checked." });
  } catch (error) {
    return readFailure(error, active);
  }
}
