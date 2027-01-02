"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRegisterVolumeAttachment } from "@/hooks/useRegisterVolumeAttachment";
import {
  couldBeUnconfirmedOpenStackWrite,
  type MutationScope,
} from "@/lib/mutations";
import {
  attachVolumeAction,
  type AttachVolumeInput,
} from "@/lib/openstack/cinder-actions";
import { novaActivityKeys } from "@/lib/openstack/nova-activity";
import type { Volume } from "@/types/openstack";

export function useSubmitVolumeAttach() {
  const queryClient = useQueryClient();
  const registerAttachment = useRegisterVolumeAttachment();

  return async (
    { regionId, projectId }: MutationScope,
    volume: Pick<Volume, "id" | "name">,
    input: Omit<AttachVolumeInput, "volumeId">,
  ) => {
    const refreshAttachmentReads = async (includeActivity: boolean) => {
      const keys: (readonly unknown[])[] = [
        [regionId, projectId, "volume", volume.id],
        [regionId, projectId, "server", input.serverId],
        [regionId, projectId, "volumes"],
        [regionId, projectId, "servers"],
      ];
      if (includeActivity)
        keys.push(novaActivityKeys(regionId, projectId, input.serverId).all);
      await Promise.all(
        keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    };

    const result = await attachVolumeAction(
      { regionId, projectId },
      { ...input, volumeId: volume.id },
    ).catch(() => undefined);
    if (
      !result ||
      (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
    ) {
      await refreshAttachmentReads(true);
      return {
        status: "unconfirmed" as const,
        message:
          "Attachment could not be confirmed. Close this dialog and check the instance and volume attachments before trying again.",
      };
    }

    if (result.ok) registerAttachment("attach", volume, input.serverId, result);
    if (result.ok || result.error.code === "conflict")
      await refreshAttachmentReads(result.ok);
    return result.ok
      ? { status: "accepted" as const }
      : {
          status: "rejected" as const,
          message: result.error.message,
          code: result.error.code,
        };
  };
}
