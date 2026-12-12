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
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { checkStorageResourceAbsence } from "./storage-resource-absence";

const volumeId = z.uuid().toLowerCase();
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
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Block Storage is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  const deleting = action === "deletion";
  const read = (suffix: string) => openstackRequest<unknown>({
    regionId,
    serviceType: "volumev3",
    serviceName: "cinder",
    apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
    path: `/volumes${suffix}`,
    errorMode: "throw",
  });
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
    if (
      volume.id !== requestedId.data ||
      normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]) !==
        normalizeMutationProjectId(active.projectId)
    ) {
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
      ? volume.status === "error_deleting" ? "failed" : volume.status === "deleted" ? "succeeded" : "pending"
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
        retryable: !deleting || error instanceof OpenStackConnectionError || status === 404 ||
          status === 408 || status === 429 || (status !== undefined && status >= 500),
      },
      active,
    );
  }
}
