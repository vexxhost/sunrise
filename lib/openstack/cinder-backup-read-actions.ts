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
import { CINDER_BACKUP_PAGE_SIZE as pageSize, cinderBackupStatusFilter, cinderBackupVolumeFilter } from "./cinder-backup-filter";
import { cinderResourceNameFilter, matchesCinderResourceName } from "./cinder-resource-name";
import {
  createCinderPageCursor,
  parseCinderPageCursor,
  verifyCinderPageCursor,
} from "./cinder-page-cursor.server";
import {
  cinderVolumeIdentity,
  cinderVolumeService,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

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
        fail_reason: z.unknown().optional(),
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

const backupSources = z.object({ volumeId: sourceId, snapshotId: sourceId });
const sourceVolume = z.object({ volume: cinderVolumeIdentity });
const sourceSnapshot = z.object({
  snapshot: z.object({
    id: backupId,
    volume_id: backupId,
    "os-extended-snapshot-attributes:project_id": z.string(),
  }),
});

export async function verifyCinderBackupSources(scope: unknown, sources: unknown) {
  const unavailable = { volume: false, snapshot: false };
  const expected = scopeSchema.safeParse(scope);
  const parsed = backupSources.safeParse(sources);
  if (!expected.success || !parsed.success) return unavailable;
  const { volumeId, snapshotId } = parsed.data;
  if (!volumeId && !snapshotId) return unavailable;

  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return unavailable;
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "volume", regionId))
    return unavailable;
  const service = { ...cinderVolumeService, regionId, errorMode: "throw" } as const;

  async function verify(path: string, matches: (data: unknown) => boolean) {
    try {
      return matches(await openstackRequest({ ...service, path }));
    } catch (error) {
      unstable_rethrow(error);
      return false;
    }
  }

  const [volume, snapshot] = await Promise.all([
    volumeId ? verify(`/volumes/${volumeId}`, (data) => {
      const { volume } = sourceVolume.parse(data);
      return matchesCinderVolume(volume, volumeId, projectId);
    }) : false,
    snapshotId ? verify(`/snapshots/${snapshotId}`, (data) => {
      const { snapshot } = sourceSnapshot.parse(data);
      return snapshot.id === snapshotId &&
        (!volumeId || snapshot.volume_id === volumeId) &&
        normalizeMutationProjectId(snapshot["os-extended-snapshot-attributes:project_id"]) ===
          normalizeMutationProjectId(projectId);
    }) : false,
  ]);
  return { volume, snapshot };
}

export async function listCinderBackupPage(
  scope: unknown,
  cursor: unknown,
  volumeId: unknown = null,
  status: unknown = null,
  name: unknown = null,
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
  const statusFilter = cinderBackupStatusFilter.safeParse(status);
  if (!statusFilter.success)
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid backup status.",
      retryable: false,
    });
  const nameFilter = cinderResourceNameFilter.safeParse(name);
  if (!nameFilter.success)
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid backup name.",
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

  const marker = pageCursor?.marker;
  try {
    const binding = ["sunrise-cinder-project-backups-v1", regionId, projectId];
    if (filter.data) binding.push(filter.data);
    if (statusFilter.data) binding.push(`status:${statusFilter.data}`);
    if (nameFilter.data) binding.push("name", nameFilter.data);
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor))
      return mutationFailure(invalidPage, active);

    const query = new URLSearchParams({
      limit: String(pageSize + 1),
      sort: "created_at:desc,id:desc",
    });
    if (filter.data) query.set("volume_id", filter.data);
    if (statusFilter.data) query.set("status", statusFilter.data);
    if (nameFilter.data) query.set("name", nameFilter.data);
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
        (statusFilter.data !== null && backup.status !== statusFilter.data) ||
        (nameFilter.data !== null && !matchesCinderResourceName(backup.name, nameFilter.data)) ||
        seen.has(backup.id)
      ) {
        throw new Error("Unexpected row in the project backup page.");
      }
      seen.add(backup.id);
    }

    const backups = page.backups
      .slice(0, pageSize)
      .map(({ [projectAttribute]: _, fail_reason, ...backup }) => ({
        ...backup,
        // Cinder can store arbitrary backend exception text here. Only expose recognized codes.
        ...(backup.status === "error" && fail_reason === "incomplete backup reset on manager restart"
          ? { failureReason: "interrupted-by-service-restart" as const }
          : {}),
      }));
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
    if (marker && error instanceof OpenStackRequestError && (error.status === 400 || error.status === 404))
      return mutationFailure({
        code: "not-found", message: "This backup page is no longer available.", retryable: false,
      }, active);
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
