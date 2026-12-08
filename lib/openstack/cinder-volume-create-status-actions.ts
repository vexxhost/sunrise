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
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { openstackRequest } from "./request-server";

const volumeId = z.uuid().toLowerCase();
const creationObservation = z.object({
  volume: z.object({
    id: volumeId,
    status: z.string(),
    "os-vol-tenant-attr:tenant_id": z.string().nullish(),
  }),
});

export async function getCinderVolumeCreateStatus(
  scope: MutationScope,
  id: unknown,
): Promise<MutationResult<OperationObservation>> {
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
  try {
    const { volume } = creationObservation.parse(
      await openstackRequest({
        regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
        path: `/volumes/${requestedId.data}`,
        errorMode: "throw",
      }),
    );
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

    return mutationSuccess({
      data:
        volume.status === "error"
          ? "failed"
          : volume.status === "available" || volume.status === "in-use"
            ? "succeeded"
            : "pending",
      message: "Volume creation status checked.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Could not verify volume creation status.",
        retryable: true,
      },
      active,
    );
  }
}
