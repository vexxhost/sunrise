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
import { isServiceEnabled } from "@/lib/service-policy";
import type { OperationObservation } from "@/lib/operation-messages";
import { openstackRequest } from "./request-server";

const instanceId = z.uuid().toLowerCase();
const launchObservation = z.object({
  server: z.object({
    id: instanceId,
    tenant_id: z.string().min(1),
    status: z.string(),
    "OS-EXT-STS:task_state": z.string().nullish(),
  }),
});

export async function getNovaLaunchStatus(
  scope: MutationScope,
  id: unknown,
): Promise<MutationResult<OperationObservation>> {
  const requestedId = instanceId.safeParse(id);
  if (!requestedId.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid instance ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable.",
        retryable: false,
      },
      active,
    );
  }
  try {
    const { server } = launchObservation.parse(
      await openstackRequest({
        regionId,
        serviceType: "compute",
        serviceName: "nova",
        apiVersion: "compute 2.79",
        path: `/servers/${requestedId.data}`,
        errorMode: "throw",
      }),
    );
    if (
      server.id !== requestedId.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        {
          code: "not-found",
          message: "Could not verify the launch target.",
          retryable: false,
        },
        active,
      );
    }

    return mutationSuccess({
      data:
        server.status === "ERROR"
          ? "failed"
          : server.status === "ACTIVE" && !server["OS-EXT-STS:task_state"]
            ? "succeeded"
            : "pending",
      message: "Instance launch status checked.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    // A failed read (including a transient 404) is not a failed launch.
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Could not verify instance launch status.",
        retryable: true,
      },
      active,
    );
  }
}
