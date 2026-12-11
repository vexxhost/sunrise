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
import { getShareSnapshot } from "./manila-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const resourceId = z.uuid().toLowerCase();
const requestSchema = z.object({
  kind: z.enum(["volume-snapshot-create", "share-snapshot-create"]),
  snapshotId: resourceId,
  sourceId: resourceId,
});

const snapshotStatus = z.object({ id: resourceId, status: z.string() });
const volumeSnapshot = z.object({
  snapshot: snapshotStatus.extend({
    volume_id: resourceId,
    "os-extended-snapshot-attributes:project_id": z.string(),
  }),
}).transform(({ snapshot }) => ({
  id: snapshot.id,
  status: snapshot.status,
  sourceId: snapshot.volume_id,
  projectId: snapshot["os-extended-snapshot-attributes:project_id"],
}));
const shareSnapshot = snapshotStatus.extend({
  share_id: resourceId,
  project_id: z.string(),
}).transform((snapshot) => ({
  id: snapshot.id,
  status: snapshot.status,
  sourceId: snapshot.share_id,
  projectId: snapshot.project_id,
}));

export async function getStorageSnapshotCreateStatus(
  scope: MutationScope,
  kind: unknown,
  snapshotId: unknown,
  sourceId: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = requestSchema.safeParse({ kind, snapshotId, sourceId });
  if (!parsed.success) {
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid storage snapshot reference.",
      retryable: false,
    }, scope);
  }

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const request = parsed.data;
  const isVolume = request.kind === "volume-snapshot-create";
  if (!isServiceEnabled(getServicePolicy(), isVolume ? "volume" : "share", regionId)) {
    return mutationFailure({
      code: "service-unavailable",
      message: "The snapshot service is unavailable.",
      retryable: false,
    }, active);
  }

  try {
    const snapshot = isVolume
      ? volumeSnapshot.safeParse(await openstackRequest({
          regionId,
          serviceType: "volumev3",
          serviceName: "cinder",
          apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
          path: `/snapshots/${request.snapshotId}`,
          errorMode: "throw",
        }))
      : shareSnapshot.safeParse(await getShareSnapshot(request.snapshotId));

    if (!snapshot.success || snapshot.data.id !== request.snapshotId ||
        snapshot.data.sourceId !== request.sourceId ||
        normalizeMutationProjectId(snapshot.data.projectId) !==
          normalizeMutationProjectId(active.projectId)) {
      return mutationFailure({
        code: "not-found",
        message: "Could not verify the snapshot in this project.",
        retryable: false,
      }, active);
    }

    const status = snapshot.data.status.toLowerCase();
    const data = status === "available" ? "succeeded"
      : status === "error" ? "failed"
      : status === "creating" ? "pending"
      : "unverified";
    return mutationSuccess({ data, message: "Snapshot creation status checked.", scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify snapshot creation status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 ||
        status === 408 || status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
