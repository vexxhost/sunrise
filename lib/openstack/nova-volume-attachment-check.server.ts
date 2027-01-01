import "server-only";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationError,
  type MutationScope,
} from "@/lib/mutations";
import { compareMicroversions, microversionSupport } from "./capabilities";
import {
  discoverComputeCapabilities,
  NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION,
} from "./capabilities-server";
import {
  cinderVolumeId,
  cinderVolumeIdentity,
  getCinderVolumeReadContext,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import {
  reviewVolumeAttachment,
  sameReviewedVolumeAttachment,
  type ReviewedVolumeAttachment,
} from "./reviewed-volume-attachment";
import { canModifyServerAttachments } from "./server-lifecycle";
import { normalizeServerDeviceName } from "./server-volumes";
import { volumeAttachIssue } from "./volume-attach-eligibility";

const NOVA_ATTACHMENT_ID_MICROVERSION = "2.89";
const BASE_VOLUME_ATTACH_MICROVERSION = "2.79";
const attachVolumeResponse = z.object({
  volume: cinderVolumeIdentity.extend({
    attachments: z.array(
      z.object({
        volume_id: cinderVolumeId.optional(),
        server_id: cinderVolumeId,
      }),
    ),
    multiattach: z.boolean().nullish(),
  }),
});
const cinderResponse = z.object({
  volume: cinderVolumeIdentity.extend({
    attachments: z.array(
      z.object({
        volume_id: cinderVolumeId,
        server_id: cinderVolumeId,
        attachment_id: cinderVolumeId,
        device: z.string(),
      }),
    ),
  }),
});
const attachmentServerFields = z.object({
  id: cinderVolumeId,
  tenant_id: z.string(),
  status: z.string(),
  locked: z.boolean().optional(),
  "OS-EXT-STS:task_state": z.string().nullable().optional(),
});
const attachServerResponse = z.object({
  server: attachmentServerFields.extend({
    "os-extended-volumes:volumes_attached": z.array(
      z.object({ id: cinderVolumeId }),
    ),
  }),
});
const novaServerResponse = z.object({
  server: attachmentServerFields.extend({
    "OS-EXT-SRV-ATTR:root_device_name": z.string().nullish(),
    image: z
      .union([z.object({ id: z.string().min(1) }), z.literal("")])
      .nullish(),
  }),
});
const novaAttachmentResponse = z.object({
  volumeAttachment: z.object({
    volumeId: cinderVolumeId,
    serverId: cinderVolumeId,
    attachment_id: cinderVolumeId.nullish(),
    device: z.string(),
    delete_on_termination: z.boolean().optional(),
  }),
});

type AttachmentIntent =
  { kind: "detach" } | { kind: "policy"; previousDeleteOnTermination: boolean };

function attachmentPreflightFailure(
  active: MutationScope,
  error: MutationError,
) {
  return {
    ok: false as const,
    result: mutationFailure({ ...error, requestAttempted: false }, active),
  };
}

function attachmentReadFailure(active: MutationScope, error: unknown) {
  unstable_rethrow(error);
  return attachmentPreflightFailure(
    active,
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "verify this volume attachment")
      : {
          code: "service-error",
          message:
            "Could not verify the volume attachment. No change was sent.",
          retryable: true,
        },
  );
}

export async function verifyNewVolumeAttachment(
  scope: MutationScope,
  {
    volumeId,
    serverId,
    tag,
  }: { volumeId: string; serverId: string; tag?: string },
) {
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context;
  const { active, read } = context;
  const fail = (error: MutationError) =>
    attachmentPreflightFailure(active, error);
  const serverPath = `/servers/${serverId}`;
  try {
    const volume = attachVolumeResponse.parse(
      await read(`/${volumeId}`),
    ).volume;
    if (!matchesCinderVolume(volume, volumeId, active.projectId))
      return fail(mutationErrorForStatus(404, "verify this volume"));
    if (
      volume.attachments.some(
        ({ volume_id }) => volume_id && volume_id !== volumeId,
      )
    ) {
      return fail({
        code: "service-error",
        message:
          "Could not verify the volume's current attachments. No change was sent.",
        retryable: true,
      });
    }
    const support = microversionSupport(
      await discoverComputeCapabilities(active.regionId!),
      BASE_VOLUME_ATTACH_MICROVERSION,
      "Attaching a volume",
    );
    if (support.status === "unsupported")
      return fail({
        code: "service-unavailable",
        message: support.message,
        retryable: false,
      });
    const apiVersion = `compute ${support.requestedMicroversion ?? BASE_VOLUME_ATTACH_MICROVERSION}`;
    const server = attachServerResponse.parse(
      await openstackRequest({
        regionId: active.regionId!,
        serviceType: "compute",
        serviceName: "nova",
        apiVersion,
        path: serverPath,
        errorMode: "throw",
      }),
    ).server;
    if (
      server.id !== serverId ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return fail(mutationErrorForStatus(404, "verify this instance"));
    }
    const issue = volumeAttachIssue(volume, server, tag);
    if (issue)
      return fail({ code: "conflict", message: issue, retryable: false });
    return {
      ok: true as const,
      scope: active,
      path: `${serverPath}/os-volume_attachments`,
      apiVersion,
    };
  } catch (error) {
    return attachmentReadFailure(active, error);
  }
}

export async function verifyReviewedVolumeAttachment(
  scope: MutationScope,
  reviewed: ReviewedVolumeAttachment,
  intent: AttachmentIntent,
) {
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context;
  const { active, read } = context;
  const { volumeId, serverId, attachmentId } = reviewed;
  const fail = (error: MutationError) =>
    attachmentPreflightFailure(active, error);
  const conflict = (message: string) =>
    fail({ code: "conflict", message, retryable: false });
  const changed = () =>
    conflict(
      "The attachment changed or could not be verified. Refresh and review it before trying again.",
    );
  const serverPath = `/servers/${serverId}`;
  const path = `${serverPath}/os-volume_attachments/${volumeId}`;

  try {
    const volume = cinderResponse.parse(await read(`/${volumeId}`)).volume;
    if (!matchesCinderVolume(volume, volumeId, active.projectId))
      return fail(mutationErrorForStatus(404, "verify this volume"));
    const targets = volume.attachments.filter(
      (entry) => entry.server_id === serverId,
    );
    if (
      volume.status !== "in-use" ||
      targets.length !== 1 ||
      targets[0].volume_id !== volumeId ||
      !sameReviewedVolumeAttachment(
        reviewed,
        reviewVolumeAttachment(volumeId, targets[0]),
      )
    ) {
      return changed();
    }

    const capabilities = await discoverComputeCapabilities(active.regionId!);
    const required =
      intent.kind === "policy"
        ? NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION
        : "2.79";
    const support = microversionSupport(
      capabilities,
      required,
      "Changing this volume attachment",
    );
    if (support.status === "unsupported") {
      return fail({
        code: "service-unavailable",
        message: support.message,
        retryable: false,
      });
    }
    const writeVersion = support.requestedMicroversion ?? required;
    const attachmentIdSupport = microversionSupport(
      capabilities,
      NOVA_ATTACHMENT_ID_MICROVERSION,
      "Reading the attachment ID",
    );
    const readVersion =
      attachmentIdSupport.requestedMicroversion ?? writeVersion;
    const nova = {
      regionId: active.regionId!,
      serviceType: "compute",
      serviceName: "nova",
      apiVersion: `compute ${readVersion}`,
      errorMode: "throw",
    } as const;
    const server = novaServerResponse.parse(
      await openstackRequest({ ...nova, path: serverPath }),
    ).server;
    if (
      server.id !== serverId ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return fail(mutationErrorForStatus(404, "verify this instance"));
    }
    const taskState = server["OS-EXT-STS:task_state"] ?? undefined;
    const shelved =
      intent.kind === "detach" &&
      !server.locked &&
      !taskState &&
      ["SHELVED", "SHELVED_OFFLOADED"].includes(server.status);
    if (
      !canModifyServerAttachments({
        status: server.status,
        locked: server.locked === true,
        "OS-EXT-STS:task_state": taskState,
      }) &&
      !shelved
    ) {
      return conflict(
        "The instance is locked or busy, or its state does not allow this attachment change.",
      );
    }
    const rootDevice = normalizeServerDeviceName(
      server["OS-EXT-SRV-ATTR:root_device_name"],
    );
    const reviewedDevice = normalizeServerDeviceName(reviewed.device);
    if (reviewedDevice === rootDevice || (!rootDevice && !server.image)) {
      return conflict(
        "Only verified data volumes can be changed here. The selected attachment is the boot volume or its role could not be verified.",
      );
    }
    const attachment = novaAttachmentResponse.parse(
      await openstackRequest({ ...nova, path }),
    ).volumeAttachment;
    if (
      attachment.serverId !== serverId ||
      attachment.volumeId !== volumeId ||
      normalizeServerDeviceName(attachment.device) !== reviewedDevice ||
      ((attachment.attachment_id != null ||
        compareMicroversions(readVersion, NOVA_ATTACHMENT_ID_MICROVERSION) >=
          0) &&
        attachment.attachment_id !== attachmentId)
    )
      return changed();
    if (
      intent.kind === "policy" &&
      attachment.delete_on_termination !== intent.previousDeleteOnTermination
    )
      return conflict(
        "The delete-with-instance setting changed or is no longer reported. Refresh before updating it.",
      );

    return {
      ok: true as const,
      scope: active,
      path,
      apiVersion: `compute ${writeVersion}`,
    };
  } catch (error) {
    return attachmentReadFailure(active, error);
  }
}
