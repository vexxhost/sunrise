"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { validationFailure } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  novaActivityRequestId,
  novaActivityRequestSchema,
} from "./nova-activity";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const novaServerId = z.uuid().toLowerCase();
const instanceOwner = z.object({
  server: z.object({ id: novaServerId, tenant_id: z.string().min(1) }),
});

export async function getNovaInstanceActivityRequest(
  scope: MutationScope,
  serverId: unknown,
  requestId: unknown,
) {
  const id = novaServerId.safeParse(serverId);
  const receipt = novaActivityRequestId.safeParse(requestId);
  if (!id.success || !receipt.success) {
    return validationFailure(scope, "Invalid instance or Nova request ID.");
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

  const request = {
    regionId,
    serviceType: "compute",
    serviceName: "nova",
    apiVersion: "compute 2.79",
    errorMode: "throw" as const,
  };
  const serverPath = `/servers/${id.data}`;
  const notFound = () =>
    mutationFailure(
      {
        code: "not-found",
        message: "This request is not available for the selected instance.",
        retryable: true,
      },
      active,
    );
  try {
    const { server } = instanceOwner.parse(
      await openstackRequest({ ...request, path: serverPath }),
    );
    if (
      server.id !== id.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return notFound();
    }

    const { instanceAction } = novaActivityRequestSchema.parse(
      await openstackRequest({
        ...request,
        path: `${serverPath}/os-instance-actions/${receipt.data}`,
      }),
    );
    if (
      instanceAction.instance_uuid.toLowerCase() !== id.data ||
      instanceAction.request_id !== receipt.data
    ) {
      return notFound();
    }
    return mutationSuccess({
      data: instanceAction,
      message: "Instance activity loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError && error.status === 404) {
      return notFound();
    }
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read this instance activity")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not read the instance activity request.",
            retryable: true,
          },
      active,
    );
  }
}
