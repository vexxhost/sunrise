import "server-only";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationFailure,
  mutationSuccess,
  type MutationFailure,
  type MutationResult,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import {
  canRemoveZoneImport,
  zoneImportInputError,
} from "@/lib/openstack/designate-import-input";
import {
  designatePreflightFailure,
  readDesignateCollection,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { OpenStackPayloadError, OpenStackRequestError } from "@/lib/openstack/request";
import { normalizeProjectId } from "@/lib/session";

const taskCollection = "/v2/zones/tasks/imports";
const importIdSchema = z.uuid().toLowerCase();
const importSchema = z.object({
  id: importIdSchema,
  project_id: z.string().min(1),
  zone_id: z.uuid().toLowerCase().nullish(),
  status: z.string().min(1),
  message: z.string().nullish(),
  created_at: z.string().nullish(),
});
const importsPageSchema = z.object({
  imports: z.array(importSchema),
  links: z.object({ next: z.string().min(1).nullish() }).nullish(),
});
type ImportRecord = z.output<typeof importSchema>;
export type DesignateZoneImport = Omit<ImportRecord, "project_id">;
type ImportResult =
  | Extract<MutationResult<DesignateZoneImport>, { ok: true }>
  | (MutationFailure & { submissionUnknown: boolean });

function isOwnedImport(task: ImportRecord, projectId: string) {
  return normalizeProjectId(task.project_id) === normalizeProjectId(projectId);
}

function asZoneImport(task: ImportRecord): DesignateZoneImport {
  return {
    id: task.id,
    status: task.status,
    zone_id: task.status === "COMPLETE" ? task.zone_id : null,
    message: task.message?.slice(0, 512),
    created_at: task.created_at,
  };
}

async function readOwnedImport(
  read: Awaited<ReturnType<typeof resolveDesignate>>["read"],
  scope: DesignateScope,
  id: string,
) {
  const task = importSchema.parse(await read(`${taskCollection}/${id}`));
  if (task.id !== id || !isOwnedImport(task, scope.projectId))
    throw new OpenStackRequestError(404, "Zone import not found");
  return task;
}

export async function getDesignateZoneImportStatus(
  expected: DesignateScope,
  importId: string,
): Promise<MutationResult<OperationReadback>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const actionLabel = "check this zone import";
  try {
    const id = importIdSchema.safeParse(importId);
    if (!id.success) throw new OpenStackRequestError(404, "Zone import not found");
    const { read } = await resolveDesignate(scope);
    const task = await readOwnedImport(read, scope, id.data);
    const data =
      task.status === "PENDING" ? "pending"
      : task.status === "ERROR" ? "failed"
      : task.status === "COMPLETE" && task.zone_id ? "succeeded"
      : "unverified";
    return mutationSuccess({ scope, data, message: "Zone import status checked." });
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, scope);
  }
}

export async function listDesignateZoneImports(scope: DesignateScope) {
  const { read } = await resolveDesignate(scope);
  const tasks = await readDesignateCollection(
    read,
    taskCollection,
    (payload) => {
      const { imports, links } = importsPageSchema.parse(payload);
      return {
        items: imports.filter((task) => isOwnedImport(task, scope.projectId)),
        next: links?.next,
      };
    },
  );
  return tasks
    .map(asZoneImport)
    .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
}

export async function removeDesignateZoneImport(
  expected: DesignateScope,
  importId: string,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const id = importIdSchema.safeParse(importId);
  if (!id.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Select a valid zone import entry.",
        retryable: false,
      },
      scope,
    );
  }

  const actionLabel = "remove this zone import entry";
  const path = `${taskCollection}/${id.data}`;
  let connection;
  try {
    connection = await resolveDesignate(scope);
    const task = await readOwnedImport(connection.read, scope, id.data);
    if (!canRemoveZoneImport(task.status)) {
      return mutationFailure(
        {
          code: "conflict",
          message:
            "Only completed or failed imports can be removed from history.",
          retryable: true,
        },
        scope,
      );
    }
  } catch (error) {
    return designatePreflightFailure(error, actionLabel, scope);
  }

  return executeOpenStackMutation({
    scope,
    serviceName: "designate",
    serviceType: "dns",
    endpointOverride: connection.endpoint,
    method: "DELETE",
    actionLabel,
    path: connection.path(path),
    successMessage: "Zone import entry removed.",
    transform: () => null,
  });
}

export async function importDesignateZone(
  expected: DesignateScope,
  input: unknown,
): Promise<ImportResult> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return { ...guarded.result, submissionUnknown: false };
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const zonefile =
    typeof input === "string" ? input.replace(/^\uFEFF/, "") : "";
  const error = zoneImportInputError(zonefile);
  if (error)
    return {
      ...mutationFailure(
        { code: "validation-failed", message: error, retryable: false },
        scope,
      ),
      submissionUnknown: false,
    };

  const actionLabel = "import a DNS zone";
  let connection;
  try {
    connection = await resolveDesignate(scope);
  } catch (error) {
    return {
      ...designatePreflightFailure(error, actionLabel, scope),
      submissionUnknown: false,
    };
  }

  const result = await executeOpenStackMutation({
    scope,
    serviceName: "designate",
    serviceType: "dns",
    endpointOverride: connection.endpoint,
    method: "POST",
    actionLabel,
    path: connection.path(taskCollection),
    rawBody: { contentType: "text/dns", text: zonefile },
    invalidates: ["/dns", "/dns/zones"],
    successMessage: "Zone import requested.",
    transform: (payload) => {
      const task = importSchema.parse(payload);
      if (!isOwnedImport(task, scope.projectId))
        throw new OpenStackPayloadError(
          "Designate returned an unrelated import",
        );
      return asZoneImport(task);
    },
  });
  if (result.ok) return result;
  return {
    ...result,
    submissionUnknown:
      result.error.code === "network-error" ||
      result.error.code === "invalid-response" ||
      (result.error.status ?? 0) >= 500,
  };
}
