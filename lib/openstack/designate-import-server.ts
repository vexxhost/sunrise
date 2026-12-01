import "server-only";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationFailure, type MutationResult } from "@/lib/mutations";
import { zoneImportInputError } from "@/lib/openstack/designate-import-input";
import {
  designatePreflightFailure,
  readDesignateCollection,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { OpenStackPayloadError } from "@/lib/openstack/request";
import { normalizeProjectId } from "@/lib/session";

const taskCollection = "/v2/zones/tasks/imports";
const importSchema = z.object({
  id: z.uuid().toLowerCase(),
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

export async function importDesignateZone(
  expected: DesignateScope,
  input: unknown,
): Promise<MutationResult<DesignateZoneImport>> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const scope = {
    ...guarded.context.scope,
    regionId: guarded.context.scope.regionId!,
  };
  const zonefile =
    typeof input === "string" ? input.replace(/^\uFEFF/, "") : "";
  const error = zoneImportInputError(zonefile);
  if (error)
    return mutationFailure(
      { code: "validation-failed", message: error, retryable: false },
      scope,
    );

  const actionLabel = "import a DNS zone";
  let connection;
  try {
    connection = await resolveDesignate(scope);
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
}
