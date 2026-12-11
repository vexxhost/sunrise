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
import { isServerTransitioning } from "./server-lifecycle";

const uuid = z.uuid().toLowerCase();
const receiptBase = z.object({
  id: uuid,
  requestId: z.string().regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
});
const standardAction = z.enum(["shelve", "unshelve", "start", "stop", "reboot"]);
const receiptSchema = z.discriminatedUnion("action", [
  receiptBase.extend({ action: standardAction }),
  receiptBase.extend({ action: z.literal("rebuild"), imageId: uuid, bootVolumeId: uuid.optional() }),
]);
const serverSchema = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string(),
    status: z.string(),
    "OS-EXT-STS:task_state": z.string().nullish().transform((state) => state ?? undefined),
    image: z.unknown().optional(),
    "os-extended-volumes:volumes_attached": z.unknown().optional(),
  }),
});
const actionSchema = z.object({
  instanceAction: z.object({
    action: z.enum([...standardAction.options, "rebuild"]),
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
const serverImageSchema = z.object({ id: uuid });
const attachedVolumesSchema = z.array(z.object({ id: uuid }));
const bootVolumeSchema = z.object({
  volume: z.object({
    id: uuid,
    status: z.string(),
    "os-vol-tenant-attr:tenant_id": z.string().nullish(),
    attachments: z.array(z.object({ volume_id: uuid, server_id: uuid })),
    volume_image_metadata: z.object({ image_id: uuid.nullish() }).nullish(),
  }),
});

const completion = {
  shelve: {
    statuses: ["SHELVED", "SHELVED_OFFLOADED"],
    events: ["compute_shelve_instance", "compute_shelve_offload_instance"],
  },
  unshelve: {
    statuses: ["ACTIVE"],
    events: ["compute_start_instance", "compute_unshelve_instance"],
  },
  rebuild: { statuses: ["ACTIVE", "SHUTOFF"], events: ["compute_rebuild_instance"] },
  start: { statuses: ["ACTIVE"], events: ["compute_start_instance"] },
  stop: { statuses: ["SHUTOFF"], events: ["compute_stop_instance"] },
  reboot: { statuses: ["ACTIVE"], events: ["compute_reboot_instance"] },
};

function lifecycleReadback(
  server: z.infer<typeof serverSchema>["server"],
  action: z.infer<typeof actionSchema>["instanceAction"],
): OperationReadback {
  if (server.status === "DELETED" || server.status === "SOFT_DELETED")
    return "unverified";
  if (isServerTransitioning(server) || action.events?.some(({ finish_time }) => !finish_time))
    return "pending";

  const { statuses, events } = completion[action.action];
  // Match a compute completion event, not scheduler or intermediary success.
  const finish = action.events?.find(({ event, result }) =>
    events.includes(event) && result === "Success",
  );
  if (finish) return statuses.includes(server.status) ? "succeeded" : "pending";
  if (action.message === "Error" || action.events?.some(({ result }) => result === "Error"))
    return "failed";
  return "pending";
}

export async function getNovaLifecycleStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid instance action receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const policy = getServicePolicy();
  if (!isServiceEnabled(policy, "compute", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Compute is unavailable.", retryable: false,
    }, active);

  const { id, action, requestId } = parsed.data;
  const bootVolumeId = parsed.data.action === "rebuild" ? parsed.data.bootVolumeId : undefined;
  if (bootVolumeId && !isServiceEnabled(policy, "volume", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Block Storage is unavailable.", retryable: false,
    }, active);
  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify this instance action in the active project.", retryable: false,
  }, active);
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Instance lifecycle status checked.",
  });
  const path = `/servers/${id}`;
  const nova = {
    regionId, serviceName: "nova", serviceType: "compute",
    errorMode: "throw", apiVersion: "compute 2.79",
  } as const;
  try {
    const server = serverSchema.safeParse(await openstackRequest({ ...nova, path })).data?.server;
    if (!server || server.id !== id || normalizeMutationProjectId(server.tenant_id) !== owner)
      return notVerified();
    const detail = actionSchema.safeParse(await openstackRequest({
      ...nova, path: `${path}/os-instance-actions/${requestId}`,
    })).data?.instanceAction;
    if (!detail || detail.action !== action || detail.instance_uuid !== id ||
        detail.request_id !== requestId || normalizeMutationProjectId(detail.project_id) !== owner)
      return notVerified();
    const state = lifecycleReadback(server, detail);
    if (state !== "succeeded" || parsed.data.action !== "rebuild") return checked(state);

    const { imageId } = parsed.data;
    if (!bootVolumeId) {
      const currentImage = serverImageSchema.safeParse(server.image).data?.id;
      return checked(currentImage === imageId ? "succeeded" : "pending");
    }

    // Nova does not return an image ID for volume-backed instances. Confirm
    // the same attached boot volume has been reimaged in Cinder.
    const attached = attachedVolumesSchema.safeParse(server["os-extended-volumes:volumes_attached"]).data;
    if (server.image !== "" || !attached?.some(({ id }) => id === bootVolumeId))
      return checked("pending");
    const volume = bootVolumeSchema.safeParse(await openstackRequest({
      regionId, serviceName: "cinder", serviceType: "volumev3",
      apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`, errorMode: "throw",
      path: `/volumes/${bootVolumeId}`,
    })).data?.volume;
    const volumeOwner = volume?.["os-vol-tenant-attr:tenant_id"];
    if (!volume || volume.id !== bootVolumeId ||
        (volumeOwner != null && normalizeMutationProjectId(volumeOwner) !== owner))
      return notVerified();
    const [attachment] = volume.attachments;
    return checked(
      volume.status === "in-use" && volume.attachments.length === 1 &&
      attachment.server_id === id && attachment.volume_id === bootVolumeId &&
      volume.volume_image_metadata?.image_id === imageId ? "succeeded" : "pending",
    );
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify this instance action.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
