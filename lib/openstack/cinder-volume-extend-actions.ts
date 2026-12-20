"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, normalizeMutationProjectId, type MutationResult, type MutationScope } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { microversionSupport } from "./capabilities";
import { discoverBlockStorageCapabilities } from "./capabilities-server";
import {
  CINDER_ATTACHED_VOLUME_EXTEND_MICROVERSION,
  cinderVolumeExtendTarget,
  cinderVolumeSize,
  getCinderAttachedVolumeExtendTarget,
  getCinderSingleVolumeAttachment,
  type CinderVolumeExtendReceipt,
} from "./cinder-volume-extend-receipt";
import { cinderVolumeId, cinderVolumeIdentity, cinderVolumeService, getCinderVolumeReadContext, matchesCinderVolume } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { canExtendVolume } from "./storage-lifecycle";

const request = cinderVolumeExtendTarget.extend({ id: cinderVolumeId }).refine(
  ({ previousSize, size }) => size > previousSize,
);
const sizeFields = cinderVolumeIdentity.extend({
  size: cinderVolumeSize,
  attachments: z.array(z.unknown()).optional(),
});
const observation = z.object({ volume: sizeFields });
const preflight = z.object({
  volume: sizeFields.extend({
    attachments: z.array(z.unknown()),
    bootable: z.unknown().optional(),
    multiattach: z.unknown().optional(),
    name: z.string().max(255).nullish(),
  }),
});
const novaServer = z.object({
  server: z.object({
    id: cinderVolumeId,
    tenant_id: z.string(),
    status: z.literal("ACTIVE"),
    "OS-EXT-STS:task_state": z.null(),
    "OS-EXT-SRV-ATTR:root_device_name": z.string().nullish(),
  }),
});
const novaAttachment = z.object({
  volumeAttachment: z.object({ volumeId: cinderVolumeId, serverId: cinderVolumeId, device: z.string() }),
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

function changedAttachment(scope: MutationScope) {
  return mutationFailure({
    code: "conflict",
    message: "Could not verify the same single data volume attachment on a running instance. Refresh the volume and check its attachment.",
    retryable: true,
  }, scope);
}

async function verifyNovaDataAttachment(regionId: string, projectId: string, serverId: string, volumeId: string, device: string) {
  const nova = {
    serviceName: "nova", serviceType: "compute", regionId, apiVersion: "compute 2.1", errorMode: "throw",
  } as const;
  const path = `/servers/${serverId}`;
  const server = novaServer.safeParse(await openstackRequest({ ...nova, path })).data?.server;
  if (!server || server.id !== serverId || server["OS-EXT-SRV-ATTR:root_device_name"] === device ||
      normalizeMutationProjectId(server.tenant_id) !== normalizeMutationProjectId(projectId)) return false;
  const attachment = novaAttachment.safeParse(await openstackRequest({
    ...nova, path: `${path}/os-volume_attachments/${volumeId}`,
  })).data?.volumeAttachment;
  return attachment?.serverId === serverId && attachment.volumeId === volumeId && attachment.device === device;
}

export async function extendCinderVolume(
  scope: MutationScope, input: unknown,
): Promise<MutationResult<CinderVolumeExtendReceipt>> {
  const parsed = request.safeParse(input);
  if (!parsed.success) return invalidSize(scope);
  const { id, previousSize, size, attachment } = parsed.data;
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  let observed;
  let apiVersion: string = cinderVolumeService.apiVersion;
  try {
    if (attachment) {
      if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!))
        return mutationFailure({
          code: "service-unavailable", message: "Compute must be available to verify this attachment.", retryable: false,
        }, active);
      const support = microversionSupport(await discoverBlockStorageCapabilities(active.regionId!),
        CINDER_ATTACHED_VOLUME_EXTEND_MICROVERSION, "Attached volume extension");
      if (support.status !== "supported" || !support.requestedMicroversion)
        return mutationFailure({
          code: "service-unavailable", message: "Could not verify support for extending attached volumes.",
          retryable: support.status === "unknown",
        }, active);
      apiVersion = `volume ${support.requestedMicroversion}`;
    }
    observed = preflight.safeParse(await (attachment ? openstackRequest({
      ...cinderVolumeService, regionId: active.regionId!, apiVersion, path: `/volumes/${id}`, errorMode: "throw",
    }) : read(`/${id}`)));
  } catch (error) {
    return readFailure(error, active);
  }
  if (!observed.success || !matchesCinderVolume(observed.data.volume, id, active.projectId)) return unknownVolume(active);
  const { volume } = observed.data;
  if (volume.size !== previousSize || (!attachment && !canExtendVolume(volume))) {
    return mutationFailure({
      code: "conflict",
      message: volume.size !== previousSize ? "The size changed. Refresh the volume and review its size before extending it."
        : "Only available, detached volumes can be extended here.",
      retryable: true,
    }, active);
  }

  if (attachment) {
    const target = getCinderAttachedVolumeExtendTarget(volume);
    const device = getCinderSingleVolumeAttachment(volume)?.device;
    if (!device || target?.serverId !== attachment.serverId || target.attachmentId !== attachment.attachmentId)
      return changedAttachment(active);
    try {
      if (!(await verifyNovaDataAttachment(active.regionId!, active.projectId, attachment.serverId, id, device)))
        return changedAttachment(active);
    } catch (error) {
      return readFailure(error, active);
    }
  }

  return executeOpenStackMutation({
    ...cinderVolumeService,
    apiVersion,
    scope: active,
    actionLabel: "extend this volume",
    method: "POST",
    path: `/volumes/${id}/action`,
    body: { "os-extend": { new_size: size } },
    invalidates: ["/compute/volumes", `/compute/volumes/${id}`],
    successMessage: "Volume extension requested.",
    transform: (_, status) => {
      if (status !== 202) throw new Error("Cinder did not acknowledge the volume extension");
      return { id, name: volume.name?.trim() || "Unnamed volume", previousSize, size, ...(attachment ? { attachment } : {}) };
    },
  });
}

export async function getCinderVolumeExtendStatus(
  scope: MutationScope, input: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = request.safeParse(input);
  if (!parsed.success) return invalidSize(scope);
  const { id, previousSize, size, attachment } = parsed.data;
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context.result;
  const { active, read } = context;
  try {
    const observed = observation.safeParse(await read(`/${id}`));
    if (!observed.success || !matchesCinderVolume(observed.data.volume, id, active.projectId)) return unknownVolume(active);
    const volume = observed.data.volume;
    if (attachment) {
      const attached = getCinderSingleVolumeAttachment(volume);
      const sameAttachment = attached?.server_id === attachment.serverId && attached.attachment_id === attachment.attachmentId;
      const data: OperationReadback = !sameAttachment ? "unverified"
        : volume.status === "in-use" && volume.size === size ? "succeeded"
        : volume.status === "error_extending" && volume.size === previousSize ? "failed"
        : volume.status === "extending" || (volume.status === "in-use" && volume.size === previousSize) ? "pending"
        : "unverified";
      return mutationSuccess({ data, scope: active, message: "Volume extension status checked." });
    }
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
