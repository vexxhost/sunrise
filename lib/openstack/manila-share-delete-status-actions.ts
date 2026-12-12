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
import { compareMicroversions, microversionSupport } from "./capabilities";
import { discoverSharedFileSystemCapabilities } from "./capabilities-server";
import { retryableDeletionRead } from "./cinder-deletion-readback";
import { normalizeManilaStatus } from "./manila-lifecycle";
import { MANILA_BASELINE_MICROVERSION, MANILA_RECYCLE_BIN_MICROVERSION, manilaMicroversion } from "./manila-microversions";
import { MANILA_SERVICE } from "./manila-server";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { checkStorageResourceAbsence } from "./storage-resource-absence";

const uuid = z.uuid().toLowerCase();
const shareResponse = z.object({
  share: z.object({
    id: uuid,
    project_id: z.string().min(1),
    status: z.string(),
    is_soft_deleted: z.boolean().optional(),
  }),
});

export async function getManilaShareDeleteStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = uuid.safeParse(reference);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Invalid share ID.", retryable: false,
  }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "share", regionId)) return mutationFailure({
    code: "service-unavailable", message: "Shared File Systems is unavailable.", retryable: false,
  }, active);

  const id = parsed.data;
  const path = `/${encodeURIComponent(active.projectId)}/shares`;
  const read = (suffix: string, version = MANILA_BASELINE_MICROVERSION) => openstackRequest<unknown>({
    ...MANILA_SERVICE, ...manilaMicroversion(version), regionId, path: `${path}${suffix}`, errorMode: "throw",
  });
  const checked = (data: OperationReadback) => mutationSuccess({
    scope: active, data, message: "Share deletion status checked.",
  });

  try {
    let response: unknown;
    try {
      response = await read(`/${id}`);
    } catch (error) {
      if (!(error instanceof OpenStackRequestError) || error.status !== 404) throw error;

      // The active inventory excludes recycled shares even on older microversions.
      const activeOutcome = await checkStorageResourceAbsence(read, "shares", id, "offset");
      if (activeOutcome !== "succeeded") return checked(activeOutcome);
      const capabilities = await discoverSharedFileSystemCapabilities(regionId);
      if (capabilities.discoveryStatus !== "available" || !capabilities.microversions) return checked("pending");
      if (compareMicroversions(capabilities.microversions.maximum, MANILA_RECYCLE_BIN_MICROVERSION) < 0)
        return checked("succeeded");
      const recycleBin = microversionSupport(capabilities, MANILA_RECYCLE_BIN_MICROVERSION, "The share recycle bin");
      const version = recycleBin.requestedMicroversion;
      if (!version) return checked("unverified");
      const recycled = await checkStorageResourceAbsence(
        (suffix) => read(`${suffix}&is_soft_deleted=true`, version), "shares", id, "offset",
      );
      return checked(recycled);
    }

    const observed = shareResponse.safeParse(response).data?.share;
    if (!observed || observed.id !== id ||
        normalizeMutationProjectId(observed.project_id) !== normalizeMutationProjectId(active.projectId))
      return mutationFailure({
        code: "not-found", message: "Could not verify the share in this project.", retryable: false,
      }, active);

    if (observed.is_soft_deleted === true) return checked("pending");
    const status = normalizeManilaStatus(observed.status);
    if (status === "deleted") return checked("succeeded");
    if (status === "error_deleting" || status === "error_deferred_deleting") return checked("failed");
    return checked("pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify share deletion status.",
      retryable: status === 404 || retryableDeletionRead(error),
    }, active);
  }
}
