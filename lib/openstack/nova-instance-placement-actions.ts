"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { microversionSupport } from "./capabilities";
import { discoverComputeCapabilities } from "./capabilities-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const pinnedAvailabilityZoneVersion = "2.96";
const uuid = z.uuid().toLowerCase();
const placementResponse = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string().min(1),
    pinned_availability_zone: z.string().trim().min(1).nullable().optional(),
  }),
});

export async function getNovaInstancePlacement(
  scope: MutationScope,
  id: unknown,
) {
  const instanceId = uuid.safeParse(id);
  if (!instanceId.success) {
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
        message: "Compute is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }
  try {
    const support = microversionSupport(
      await discoverComputeCapabilities(regionId),
      pinnedAvailabilityZoneVersion,
      "Pinned availability zone",
    );
    if (support.status === "unsupported") {
      return mutationSuccess({
        data: { status: "unsupported" as const },
        message: support.message,
        scope: active,
      });
    }
    if (support.status === "unknown") {
      return mutationFailure(
        {
          code: "service-unavailable",
          message: "Could not verify pinned availability zone support.",
          retryable: true,
        },
        active,
      );
    }
    const { server } = placementResponse.parse(
      await openstackRequest({
        serviceType: "compute",
        serviceName: "nova",
        apiVersion: `compute ${support.requestedMicroversion ?? pinnedAvailabilityZoneVersion}`,
        regionId,
        path: `/servers/${instanceId.data}`,
        errorMode: "throw",
      }),
    );
    if (
      server.id !== instanceId.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(404, "find the instance"),
        active,
      );
    }
    return mutationSuccess({
      data: {
        status: "available" as const,
        pinnedAvailabilityZone: server.pinned_availability_zone,
      },
      message: "Instance placement loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(
            error.status,
            "read the pinned availability zone",
          )
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not read the pinned availability zone.",
            retryable: true,
          },
      active,
    );
  }
}
