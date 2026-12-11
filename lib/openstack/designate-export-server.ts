import "server-only";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationSuccess, type MutationResult } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import {
  designatePreflightFailure,
  parseZoneId,
  readOwnedZone,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
  serviceUrl,
} from "@/lib/openstack/request";
import { normalizeProjectId } from "@/lib/session";

const taskCollection = "/v2/zones/tasks/exports";
const exportSchema = z.object({
  id: z.uuid().toLowerCase(),
  zone_id: z.uuid().toLowerCase().nullish(),
  project_id: z.string().min(1),
  status: z.string().min(1),
  location: z.string().nullish(),
});
const exportPageSchema = z.object({ exports: z.array(exportSchema) });
type ExportRecord = z.output<typeof exportSchema>;
type Connection = Awaited<ReturnType<typeof resolveDesignate>>;
export type DesignateZoneExport = {
  id: string;
  state: "pending" | "ready" | "failed" | "unsupported" | "unverified";
};

function isOwnedExport(
  record: ExportRecord,
  scope: DesignateScope,
  zoneId: string,
) {
  return (
    record.zone_id === zoneId &&
    normalizeProjectId(record.project_id) ===
      normalizeProjectId(scope.projectId)
  );
}

function asZoneExport(record: ExportRecord): DesignateZoneExport {
  const state = record.status === "PENDING" ? "pending"
    : record.status === "ERROR" ? "failed"
    : record.status !== "COMPLETE" ? "unverified"
    : record.location?.startsWith("designate://") ? "ready"
    : "unsupported";
  return { id: record.id, state };
}

async function loadExportZone(
  connection: Connection,
  scope: DesignateScope,
  id: string,
) {
  const { zone } = await readOwnedZone(connection.read, scope, id);
  if (zone.status !== "ACTIVE" || zone.action !== "NONE")
    throw new OpenStackRequestError(409, "DNS zone is not active");
  return zone;
}

export async function prepareDesignateZoneExport(
  expected: DesignateScope,
  zoneId: string,
): Promise<MutationResult<DesignateZoneExport & { created: boolean }>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const actionLabel = "export this DNS zone";
  let connection: Connection;
  let id: string;
  try {
    id = parseZoneId(zoneId);
    connection = await resolveDesignate(scope);
    await loadExportZone(connection, scope, id);
    const filter = new URLSearchParams({
      zone_id: id,
      sort_key: "created_at",
      sort_dir: "desc",
      limit: "100",
    });
    const { exports } = exportPageSchema.parse(
      await connection.read(`${taskCollection}?${filter}`),
    );
    // Designate-hosted tasks render the live zone when the file is requested.
    const existing = exports.find(
      (item) =>
        isOwnedExport(item, scope, id) &&
        ["PENDING", "COMPLETE"].includes(item.status),
    );
    if (existing)
      return mutationSuccess({
        scope,
        data: { ...asZoneExport(existing), created: false },
        message: "Export found.",
      });
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, scope);
  }

  return executeOpenStackMutation({
    scope,
    serviceName: "designate",
    serviceType: "dns",
    endpointOverride: connection.endpoint,
    method: "POST",
    actionLabel,
    path: connection.path(`/v2/zones/${id}/tasks/export`),
    successMessage: "Zone export requested.",
    transform: (payload) => {
      const task = exportSchema.parse(payload);
      if (!isOwnedExport(task, scope, id))
        throw new OpenStackPayloadError(
          "Designate returned an unrelated export",
        );
      return { ...asZoneExport(task), created: true };
    },
  });
}

async function readOwnedExport(
  connection: Connection,
  scope: DesignateScope,
  zoneId: string,
  exportId: string,
) {
  const task = exportSchema.parse(
    await connection.read(`${taskCollection}/${exportId}`),
  );
  if (task.id !== exportId || !isOwnedExport(task, scope, zoneId))
    throw new OpenStackRequestError(404, "Zone export not found");
  return asZoneExport(task);
}

function exportTaskId(value: string) {
  const id = z.uuid().toLowerCase().safeParse(value);
  if (!id.success)
    throw new OpenStackRequestError(404, "Zone export not found");
  return id.data;
}

export async function getDesignateZoneExport(
  scope: DesignateScope,
  zoneId: string,
  exportId: string,
) {
  const id = parseZoneId(zoneId);
  const taskId = exportTaskId(exportId);
  const connection = await resolveDesignate(scope);
  await readOwnedZone(connection.read, scope, id);
  return readOwnedExport(connection, scope, id, taskId);
}

export async function getDesignateZoneExportStatus(
  expected: DesignateScope,
  zoneId: string,
  exportId: string,
): Promise<MutationResult<OperationReadback>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  try {
    const { state } = await getDesignateZoneExport(scope, zoneId, exportId);
    const data =
      state === "ready" ? "succeeded"
      : state === "unsupported" ? "unverified"
      : state;
    return mutationSuccess({ scope, data, message: "Zone export status checked." });
  } catch (error) {
    return designatePreflightFailure(error, "check this zone export", scope);
  }
}

export async function getDesignateZoneExportFile(
  scope: DesignateScope,
  zoneId: string,
  exportId: string,
  signal: AbortSignal,
) {
  const id = parseZoneId(zoneId);
  const taskId = exportTaskId(exportId);
  const connection = await resolveDesignate(scope);
  const zone = await loadExportZone(connection, scope, id);
  const task = await readOwnedExport(connection, scope, id, taskId);
  if (task.state !== "ready")
    throw new OpenStackRequestError(409, "Zone export is not ready");
  // Never send the scoped token to a location supplied by an export task.
  const url = serviceUrl(
    connection.endpoint,
    connection.path(`${taskCollection}/${taskId}/export`),
  );
  const response = await fetch(url, {
    headers: { Accept: "text/dns", "X-Auth-Token": connection.projectToken },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok)
    throw new OpenStackRequestError(
      response.status,
      "Zone export file unavailable",
    );
  const mediaType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (mediaType !== "text/dns" || !response.body)
    throw new OpenStackPayloadError(
      "Designate returned an invalid zone file response",
    );
  const name = zone.name
    .replace(/\.$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .slice(0, 240);
  return { body: response.body, filename: `${name || "zone"}.zone` };
}
