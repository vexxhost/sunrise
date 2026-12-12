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
import type { BatchOperationObservation, OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { CINDER_BASELINE_MICROVERSION } from "./capabilities-server";
import { volumeSnapshotDeleteBatchTargets } from "./cinder-deletion-receipts";
import { cinderDeletionOutcome, readCinderDeletionBatch, retryableDeletionRead } from "./cinder-deletion-readback";
import { MANILA_BASELINE_MICROVERSION, manilaMicroversion } from "./manila-microversions";
import { MANILA_SERVICE } from "./manila-server";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { checkStorageResourceAbsence } from "./storage-resource-absence";

const resourceId = z.uuid().toLowerCase();
const requestSchema = z.object({
  kind: z.enum([
    "volume-snapshot-create", "share-snapshot-create",
    "volume-snapshot-delete", "share-snapshot-delete",
  ]),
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
const shareSnapshot = z.object({
  snapshot: snapshotStatus.extend({ share_id: resourceId, project_id: z.string() }),
}).transform(({ snapshot }) => ({
  id: snapshot.id,
  status: snapshot.status,
  sourceId: snapshot.share_id,
  projectId: snapshot.project_id,
}));

async function getSnapshotReadContext(scope: MutationScope, isVolume: boolean) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), isVolume ? "volume" : "share", regionId)) {
    return { ok: false as const, result: mutationFailure({
      code: "service-unavailable",
      message: "The snapshot service is unavailable.",
      retryable: false,
    }, active) };
  }

  const service = isVolume
    ? {
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: `volume ${CINDER_BASELINE_MICROVERSION}`,
      }
    : { ...MANILA_SERVICE, ...manilaMicroversion(MANILA_BASELINE_MICROVERSION) };
  const path = isVolume ? "/snapshots" : `/${encodeURIComponent(active.projectId)}/snapshots`;
  const read = (suffix: string) => openstackRequest<unknown>({
    ...service, regionId, path: `${path}${suffix}`, errorMode: "throw",
  });
  return { ok: true as const, active, read };
}

function matchesSnapshot(snapshot: z.output<typeof volumeSnapshot>, id: string, sourceId: string, projectId: string) {
  return snapshot.id === id && snapshot.sourceId === sourceId &&
    normalizeMutationProjectId(snapshot.projectId) === normalizeMutationProjectId(projectId);
}

export async function getStorageSnapshotStatus(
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

  const request = parsed.data;
  const isVolume = request.kind === "volume-snapshot-create" || request.kind === "volume-snapshot-delete";
  const deleting = request.kind === "volume-snapshot-delete" || request.kind === "share-snapshot-delete";
  const context = await getSnapshotReadContext(scope, isVolume);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const message = deleting ? "Snapshot deletion status checked." : "Snapshot creation status checked.";
  try {
    let response: unknown;
    try {
      response = await read(`/${request.snapshotId}`);
    } catch (error) {
      if (!deleting || !(error instanceof OpenStackRequestError) || error.status !== 404) throw error;
      // Confirm removal from the project list, not physical reclamation on Manila.
      const data = await checkStorageResourceAbsence(read, "snapshots", request.snapshotId, isVolume ? "marker" : "offset");
      return mutationSuccess({ data, message, scope: active });
    }
    const snapshot = (isVolume ? volumeSnapshot : shareSnapshot).safeParse(response);

    if (!snapshot.success || !matchesSnapshot(snapshot.data, request.snapshotId, request.sourceId, active.projectId)) {
      return mutationFailure({
        code: "not-found",
        message: "Could not verify the snapshot in this project.",
        retryable: false,
      }, active);
    }

    const status = snapshot.data.status.toLowerCase();
    const data = deleting
      ? cinderDeletionOutcome(status)
      : status === "available" ? "succeeded" : status === "error" ? "failed" : status === "creating" ? "pending" : "unverified";
    return mutationSuccess({ data, message, scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: deleting ? "Could not verify snapshot deletion status." : "Could not verify snapshot creation status.",
      retryable: status === 404 || retryableDeletionRead(error),
    }, active);
  }
}

export async function getCinderSnapshotDeleteBatchStatus(
  scope: MutationScope,
  reference: unknown,
): Promise<MutationResult<BatchOperationObservation[]>> {
  const parsed = volumeSnapshotDeleteBatchTargets.safeParse(reference);
  if (!parsed.success || parsed.data.some(({ outcome }) => outcome)) return mutationFailure({
    code: "validation-failed", message: "Invalid snapshot deletion batch.", retryable: false,
  }, scope);
  const context = await getSnapshotReadContext(scope, true);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const data = await readCinderDeletionBatch("snapshots", parsed.data, async ({ id, sourceId }) => {
    const snapshot = volumeSnapshot.parse(await read(`/${id}`));
    return matchesSnapshot(snapshot, id, sourceId, active.projectId) ? cinderDeletionOutcome(snapshot.status) : "unverified";
  }, read);
  return mutationSuccess({ scope: active, data, message: "Volume snapshot deletion batch checked." });
}
