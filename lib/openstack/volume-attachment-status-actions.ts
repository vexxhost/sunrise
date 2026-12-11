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

const uuid = z.uuid().toLowerCase();
const receiptSchema = z.object({
  action: z.enum(["attach", "detach"]),
  volumeId: uuid,
  serverId: uuid,
  requestId: z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
});
const serverSchema = z.object({ server: z.object({ id: uuid, tenant_id: z.string() }) });
const activitySchema = z.object({
  instanceAction: z.object({
    action: z.string(),
    instance_uuid: uuid,
    project_id: z.string(),
    request_id: z.string(),
    message: z.string().nullish(),
    events: z.array(z.object({
      event: z.string(),
      result: z.string().nullish(),
      finish_time: z.string().nullish(),
    })).nullish(),
  }),
});
const volumeSchema = z.object({
  volume: z.object({
    id: uuid,
    "os-vol-tenant-attr:tenant_id": z.string(),
    status: z.string(),
    attachments: z.array(z.object({
      server_id: uuid.nullish(),
      volume_id: uuid.optional(),
    })),
  }),
});

function activityReadback(
  activity: z.infer<typeof activitySchema>["instanceAction"],
  action: "attach" | "detach",
) {
  // Shelved-offloaded instances are handled by Nova's API process instead
  // of a compute worker, but still produce a matching attachment event.
  const events = activity.events?.filter(({ event }) =>
    event === `compute_${action}_volume` || event === `api_${action}_volume`,
  );
  if (events?.some(({ finish_time }) => !finish_time)) return "pending";
  if (events?.some(({ result }) => result === "Success")) return "succeeded";
  if (activity.message === "Error" || events?.some(({ result }) => result === "Error"))
    return "failed";
  return "pending";
}

function attachmentReached(
  volume: z.infer<typeof volumeSchema>["volume"],
  { action, serverId }: z.infer<typeof receiptSchema>,
) {
  const attachedHere = volume.attachments.some(({ server_id }) => server_id === serverId);
  if (action === "attach") return volume.status === "in-use" && attachedHere;
  if (volume.status === "available") return volume.attachments.length === 0;
  return volume.status === "in-use" && !attachedHere && volume.attachments.length > 0 &&
    volume.attachments.every(({ server_id }) => server_id != null);
}

export async function getVolumeAttachmentStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(reference);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid volume attachment receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const policy = getServicePolicy();
  if (!isServiceEnabled(policy, "compute", regionId) || !isServiceEnabled(policy, "volume", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Compute or Block Storage is unavailable.", retryable: false,
    }, active);

  const { action, serverId, volumeId, requestId } = parsed.data;
  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify this volume attachment in the active project.", retryable: false,
  }, active);
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Volume attachment status checked.",
  });
  const serverPath = `/servers/${serverId}`;
  const nova = {
    regionId, serviceType: "compute", serviceName: "nova",
    errorMode: "throw", apiVersion: "compute 2.79",
  } as const;
  try {
    const server = serverSchema.safeParse(await openstackRequest({
      ...nova, path: serverPath,
    })).data?.server;
    if (!server || server.id !== serverId || normalizeMutationProjectId(server.tenant_id) !== owner)
      return notVerified();
    const activity = activitySchema.safeParse(await openstackRequest({
      ...nova, path: `${serverPath}/os-instance-actions/${requestId}`,
    })).data?.instanceAction;
    if (!activity || activity.action !== `${action}_volume` ||
        activity.instance_uuid !== serverId || activity.request_id !== requestId ||
        normalizeMutationProjectId(activity.project_id) !== owner)
      return notVerified();
    const novaState = activityReadback(activity, action);
    if (novaState === "pending") return checked("pending");

    const volume = volumeSchema.safeParse(await openstackRequest({
      regionId, serviceType: "volumev3", serviceName: "cinder",
      apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
      errorMode: "throw", path: `/volumes/${volumeId}`,
    })).data?.volume;
    if (!volume || volume.id !== volumeId ||
        normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]) !== owner ||
        volume.attachments.some(({ volume_id }) => volume_id && volume_id !== volumeId))
      return notVerified();
    if (novaState === "failed") return checked("failed");
    return checked(attachmentReached(volume, parsed.data) ? "succeeded" : "pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify volume attachment status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
