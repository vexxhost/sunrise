"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { cinderDetailApiVersion } from "./capabilities-server";
import { cinderBackupVolumeFilter } from "./cinder-backup-filter";
import {
  createCinderPageCursor,
  parseCinderPageCursor,
  verifyCinderPageCursor,
} from "./cinder-page-cursor.server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const pageSize = 20;
const scopeSchema = z.object({
  regionId: z.string().min(1),
  projectId: z.string().min(1),
});
const backupId = z.uuid().toLowerCase();
const sourceId = backupId
  .nullish()
  .transform((id) =>
    !id || id === "00000000-0000-0000-0000-000000000000" ? null : id,
  );
const projectAttribute = "os-backup-project-attr:project_id";
const backupPage = z.object({
  backups: z
    .array(
      z.object({
        id: backupId,
        name: z.string().nullish(),
        description: z.string().nullish(),
        status: z.string().min(1),
        volume_id: sourceId,
        snapshot_id: sourceId,
        size: z.number().int().nonnegative().nullish(),
        created_at: z.string().nullish(),
        data_timestamp: z.string().nullish(),
        availability_zone: z.string().nullish(),
        is_incremental: z.boolean().nullish(),
        has_dependent_backups: z.boolean().nullish(),
        [projectAttribute]: z.string().nullish(),
      }),
    )
    .max(pageSize + 1),
  backups_links: z.array(z.object({ rel: z.string() })).nullish(),
});

const invalidPage = {
  code: "validation-failed",
  message: "Invalid backup page.",
  retryable: false,
} as const;

export async function listCinderBackupPage(
  scope: unknown,
  cursor: unknown,
  volumeId: unknown = null,
) {
  const expected = scopeSchema.safeParse(scope);
  const pageCursor = parseCinderPageCursor(cursor);
  if (!expected.success || (cursor !== null && !pageCursor))
    return mutationFailure(invalidPage);
  const filter = cinderBackupVolumeFilter.safeParse(volumeId);
  if (!filter.success)
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid source volume ID.",
      retryable: false,
    });

  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;
  const { scope: active } = guarded.context;
  const regionId = active.regionId!;
  const projectId = normalizeMutationProjectId(active.projectId);
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Block Storage is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }

  try {
    const binding = ["sunrise-cinder-project-backups-v1", regionId, projectId];
    if (filter.data) binding.push(filter.data);
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor))
      return mutationFailure(invalidPage, active);

    const query = new URLSearchParams({
      limit: String(pageSize + 1),
      sort: "created_at:desc,id:desc",
    });
    if (filter.data) query.set("volume_id", filter.data);
    const marker = pageCursor?.marker;
    if (marker) query.set("marker", marker);
    // Cinder lists only the token's project without all_tenants, even for an
    // admin token. The optional project attribute is hidden from regular users.
    const page = backupPage.parse(
      await openstackRequest({
        serviceType: "volumev3",
        serviceName: "cinder",
        regionId,
        apiVersion: await cinderDetailApiVersion(regionId),
        path: `/backups/detail?${query}`,
        errorMode: "throw",
      }),
    );
    const seen = new Set(marker ? [marker] : []);
    for (const backup of page.backups) {
      const owner = backup[projectAttribute];
      if (
        (owner != null && normalizeMutationProjectId(owner) !== projectId) ||
        (filter.data !== null && backup.volume_id !== filter.data) ||
        seen.has(backup.id)
      ) {
        throw new Error("Unexpected row in the project backup page.");
      }
      seen.add(backup.id);
    }

    const backups = page.backups
      .slice(0, pageSize)
      .map(({ [projectAttribute]: _, ...backup }) => backup);
    const more =
      page.backups.length > pageSize ||
      page.backups_links?.some(({ rel }) => rel === "next");
    const next = backups.at(-1)?.id;
    if (more && !next) throw new Error("Backup page has no continuation row.");

    return mutationSuccess({
      scope: active,
      data: {
        backups,
        nextCursor: more && next ? createCinderPageCursor(binding, next) : null,
      },
      message: "Backups loaded.",
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "list volume backups")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not load volume backups. Try again shortly.",
            retryable: true,
          },
      active,
    );
  }
}
