import "server-only";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationFailure, normalizeMutationProjectId, type MutationScope } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { volumeDeleteReceipt } from "./cinder-deletion-receipts";
import { openstackRequest } from "./request-server";

export const cinderVolumeId = volumeDeleteReceipt.shape.id;
export const cinderVolumeIdentity = z.object({
  id: cinderVolumeId,
  status: z.string(),
  "os-vol-tenant-attr:tenant_id": z.string().nullish(),
});
export const cinderVolumeService = {
  serviceType: "volumev3", serviceName: "cinder", apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
} as const;

export async function getCinderVolumeReadContext(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return { ok: false as const, result: mutationFailure({
      code: "service-unavailable", message: "Block Storage is unavailable.", retryable: false,
    }, active) };
  }
  const read = (suffix: string) => openstackRequest<unknown>({
    ...cinderVolumeService, regionId, path: `/volumes${suffix}`, errorMode: "throw",
  });
  return { ok: true as const, active, read };
}

export function matchesCinderVolume(volume: z.output<typeof cinderVolumeIdentity>, id: string, projectId: string) {
  return volume.id === id && normalizeMutationProjectId(volume["os-vol-tenant-attr:tenant_id"]) ===
    normalizeMutationProjectId(projectId);
}
