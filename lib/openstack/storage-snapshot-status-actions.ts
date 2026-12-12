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
import { MANILA_BASELINE_MICROVERSION, manilaMicroversion } from "./manila-microversions";
import { MANILA_SERVICE } from "./manila-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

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
const snapshotPage = z.object({
  snapshots: z.array(z.object({ id: resourceId })),
  snapshots_links: z.array(z.object({ rel: z.string() })).nullish(),
});

async function checkSnapshotAbsence(
  read: (suffix: string) => Promise<unknown>,
  id: string,
  isVolume: boolean,
): Promise<OperationReadback> {
  const seen = new Set<string>();
  const query = new URLSearchParams({ all_tenants: "0", limit: "100", sort_key: "id", sort_dir: "asc" });
  // Confirm removal from the project list, not physical reclamation on Manila.
  // Advance locally rather than following upstream pagination URLs.
  for (let page = 0; page < 10; page++) {
    const data = snapshotPage.parse(await read(`?${query}`));
    if (data.snapshots.some((snapshot) => snapshot.id === id)) return "pending";
    if (data.snapshots.length === 0)
      return data.snapshots_links?.some(({ rel }) => rel === "next") ? "unverified" : "succeeded";
    for (const snapshot of data.snapshots) {
      if (seen.has(snapshot.id)) return "unverified";
      seen.add(snapshot.id);
    }
    if (isVolume) query.set("marker", data.snapshots.at(-1)!.id);
    else query.set("offset", String(seen.size));
  }
  return "unverified";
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

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const request = parsed.data;
  const isVolume = request.kind === "volume-snapshot-create" || request.kind === "volume-snapshot-delete";
  const deleting = request.kind === "volume-snapshot-delete" || request.kind === "share-snapshot-delete";
  if (!isServiceEnabled(getServicePolicy(), isVolume ? "volume" : "share", regionId)) {
    return mutationFailure({
      code: "service-unavailable",
      message: "The snapshot service is unavailable.",
      retryable: false,
    }, active);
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
  const message = deleting ? "Snapshot deletion status checked." : "Snapshot creation status checked.";
  try {
    let response: unknown;
    try {
      response = await read(`/${request.snapshotId}`);
    } catch (error) {
      if (!deleting || !(error instanceof OpenStackRequestError) || error.status !== 404) throw error;
      const data = await checkSnapshotAbsence(read, request.snapshotId, isVolume);
      return mutationSuccess({ data, message, scope: active });
    }
    const snapshot = (isVolume ? volumeSnapshot : shareSnapshot).safeParse(response);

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
    const data = deleting
      ? status === "deleted" ? "succeeded" : status === "error_deleting" ? "failed" : "pending"
      : status === "available" ? "succeeded" : status === "error" ? "failed" : status === "creating" ? "pending" : "unverified";
    return mutationSuccess({ data, message, scope: active });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: deleting ? "Could not verify snapshot deletion status." : "Could not verify snapshot creation status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 ||
        status === 408 || status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
