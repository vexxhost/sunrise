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
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import {
  novaLifecycleAction,
  novaLifecycleBatchReceipt,
  novaLifecycleReceipt,
  type NovaLifecycleBatchObservation,
  type NovaPermanentDeletion,
} from "./nova-lifecycle-receipts";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { isServerTransitioning } from "./server-lifecycle";

const uuid = z.uuid().toLowerCase();
const receiptSchema = z.discriminatedUnion("action", [
  novaLifecycleReceipt.extend({ action: novaLifecycleAction }),
  novaLifecycleReceipt.extend({ action: z.literal("rebuild"), imageId: uuid, bootVolumeId: uuid.optional() }),
]);
type LifecycleReadback = NovaLifecycleBatchObservation["outcome"] | "pending" | NovaPermanentDeletion;
const serverSchema = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string(),
    status: z.string(),
    locked: z.boolean().optional(),
    "OS-EXT-STS:task_state": z.string().nullish().transform((state) => state ?? undefined),
    image: z.unknown().optional(),
    "os-extended-volumes:volumes_attached": z.unknown().optional(),
  }),
});
const actionSchema = z.object({
  instanceAction: z.object({
    action: z.enum([...novaLifecycleAction.options, "rebuild"]),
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
  pause: { statuses: ["PAUSED"], events: ["compute_pause_instance"] },
  unpause: { statuses: ["ACTIVE"], events: ["compute_unpause_instance"] },
  suspend: { statuses: ["SUSPENDED"], events: ["compute_suspend_instance"] },
  resume: { statuses: ["ACTIVE"], events: ["compute_resume_instance"] },
  lock: { locked: true, events: ["api_lock"] },
  unlock: { locked: false, events: ["api_unlock"] },
};
const deleteEvents = new Set(["compute_terminate_instance", "compute_soft_delete_instance"]);

function lifecycleReadback(
  server: z.infer<typeof serverSchema>["server"] | null,
  action: z.infer<typeof actionSchema>["instanceAction"],
): LifecycleReadback {
  const removed = !server || server.status === "DELETED" || server.status === "SOFT_DELETED";
  const unfinished = action.events?.some(({ finish_time }) => !finish_time);
  if (action.action === "delete") {
    if (unfinished || (server && isServerTransitioning(server))) return "pending";
    const events = action.events?.filter(({ event }) => deleteEvents.has(event));
    if (action.message === "Error" || events?.some(({ result }) => result === "Error"))
      return "failed";
    if (!removed || !events?.some(({ result }) => result === "Success")) return "pending";
    // Both actions can hide the server, but only termination is irreversible.
    if (server?.status !== "SOFT_DELETED" && events.some(({ event, result }) =>
      event === "compute_terminate_instance" && result === "Success"))
      return { state: "succeeded", permanentlyDeleted: true };
    return "succeeded";
  }
  if (removed) return "unverified";
  const expected = completion[action.action];
  const lockChange = "locked" in expected;
  // Lock changes finish in Nova API independently of compute tasks.
  if ((!lockChange && isServerTransitioning(server)) || unfinished)
    return "pending";

  const finish = action.events?.find(({ event, result }) =>
    expected.events.includes(event) && result === "Success",
  );
  if (finish) {
    const confirmed = lockChange
      ? server.locked === expected.locked
      : expected.statuses.includes(server.status);
    return confirmed ? "succeeded" : "pending";
  }
  if (action.message === "Error" || action.events?.some(({ result }) => result === "Error"))
    return "failed";
  return "pending";
}

async function guardNovaLifecycleRead(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const { scope: active } = guarded.context;
  if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!))
    return { ok: false, result: mutationFailure({
      code: "service-unavailable", message: "Compute is unavailable.", retryable: false,
    }, active) } as const;
  return guarded;
}

async function readNovaLifecycleStatus(
  active: MutationScope,
  receipt: z.output<typeof receiptSchema>,
): Promise<MutationResult<LifecycleReadback>> {
  const regionId = active.regionId!;
  const { id, action, requestId } = receipt;
  const bootVolumeId = receipt.action === "rebuild" ? receipt.bootVolumeId : undefined;
  if (bootVolumeId && !isServiceEnabled(getServicePolicy(), "volume", regionId))
    return mutationFailure({
      code: "service-unavailable", message: "Block Storage is unavailable.", retryable: false,
    }, active);
  const owner = normalizeMutationProjectId(active.projectId);
  const notVerified = () => mutationFailure({
    code: "not-found", message: "Could not verify this instance action in the active project.", retryable: false,
  }, active);
  const checked = (data: LifecycleReadback) => mutationSuccess({
    scope: active, data, message: "Instance lifecycle status checked.",
  });
  const path = `/servers/${id}`;
  const nova = {
    regionId, serviceName: "nova", serviceType: "compute",
    errorMode: "throw", apiVersion: "compute 2.79",
  } as const;
  try {
    const server = await openstackRequest({ ...nova, path })
      .then((response) => serverSchema.safeParse(response).data?.server)
      .catch((error: unknown) => {
        // Activity is still available after deletion; a server 404 alone proves nothing.
        if (action === "delete" && error instanceof OpenStackRequestError && error.status === 404)
          return null;
        throw error;
      });
    if (server === undefined || (server && (server.id !== id || normalizeMutationProjectId(server.tenant_id) !== owner)))
      return notVerified();
    const detail = actionSchema.safeParse(await openstackRequest({
      ...nova, path: `${path}/os-instance-actions/${requestId}`,
    })).data?.instanceAction;
    if (!detail || detail.action !== action || detail.instance_uuid !== id ||
        detail.request_id !== requestId || normalizeMutationProjectId(detail.project_id) !== owner)
      return notVerified();
    const state = lifecycleReadback(server, detail);
    if (state !== "succeeded" || receipt.action !== "rebuild") return checked(state);
    if (!server) return notVerified();

    const { imageId } = receipt;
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

export async function getNovaLifecycleStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<LifecycleReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid instance action receipt.", retryable: false,
    }, scope);
  const guarded = await guardNovaLifecycleRead(scope);
  if (!guarded.ok) return guarded.result;
  return readNovaLifecycleStatus(guarded.context.scope, parsed.data);
}

export async function getNovaLifecycleBatchStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<NovaLifecycleBatchObservation[]>> {
  const parsed = novaLifecycleBatchReceipt.safeParse(receipt);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid instance batch receipt.", retryable: false,
    }, scope);
  const guarded = await guardNovaLifecycleRead(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const { action, targets } = parsed.data;
  const observations: NovaLifecycleBatchObservation[] = [];

  // Limit concurrent per-instance Activity reads; callers only submit unresolved receipts.
  const concurrency = 5;
  for (let index = 0; index < targets.length; index += concurrency) {
    const current = await Promise.all(targets.slice(index, index + concurrency).map(async ({ id, requestId }) => {
      const readback = await readNovaLifecycleStatus(active, { action, id, requestId });
      const outcome = readback.ok ? readback.data : readback.error.retryable ? "pending" : "unverified";
      return { id, requestId, outcome };
    }));
    for (const { id, requestId, outcome } of current) {
      if (outcome === "pending") continue;
      observations.push(typeof outcome === "string" ? { id, requestId, outcome }
        : { id, requestId, outcome: outcome.state, permanentlyDeleted: outcome.permanentlyDeleted });
    }
  }
  return mutationSuccess({ scope: active, data: observations, message: "Instance batch lifecycle status checked." });
}
