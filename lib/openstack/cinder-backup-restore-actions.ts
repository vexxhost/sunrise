"use server";

import { z } from "zod";
import { validationFailure } from "@/lib/mutation-input";
import { mutationFailure } from "@/lib/mutations";
import { cinderBackupStatusFilter, cinderBackupVolumeFilter } from "./cinder-backup-filter";
import { listCinderBackupPage } from "./cinder-backup-read-actions";
import { cinderResourceNameFilter, MAX_CINDER_RESOURCE_NAME } from "./cinder-resource-name";
import { cinderVolumeSize } from "./cinder-volume-extend-receipt";
import { cinderVolumeId, cinderVolumeService } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";

const restoreRequest = z.strictObject({
  backupId: z.uuid().toLowerCase(),
  size: cinderVolumeSize,
  name: z.string().trim().min(1).max(MAX_CINDER_RESOURCE_NAME),
  inventory: z.strictObject({
    cursor: z.string().max(512).nullable(),
    volumeId: cinderBackupVolumeFilter,
    status: cinderBackupStatusFilter,
    name: cinderResourceNameFilter,
  }),
});

const restoreResponse = z.object({
  restore: z.object({ backup_id: z.uuid().toLowerCase(), volume_id: cinderVolumeId, volume_name: z.string() }),
});

export type CinderBackupInventoryPage = z.input<typeof restoreRequest>["inventory"];

export async function restoreCinderBackupToNewVolume(scope: unknown, input: unknown) {
  const parsed = restoreRequest.safeParse(input);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Select a backup and enter a valid name for the new volume.", retryable: false,
  });
  const { backupId, name, size, inventory } = parsed.data;
  // The token-scoped list proves membership even when Cinder hides the owner in backup detail.
  const page = await listCinderBackupPage(scope, inventory.cursor, inventory.volumeId, inventory.status, inventory.name);
  if (!page.ok) return mutationFailure({ ...page.error, requestAttempted: false }, page.scope);

  const active = page.scope;
  const backup = page.data.backups.find(({ id }) => id === backupId);
  if (!backup || backup.status !== "available" || backup.size !== size) return validationFailure(
    active, "The backup must still be available at the size you reviewed. Refresh Backups and try again.",
  );

  const result = await executeOpenStackMutation({
    scope: active,
    ...cinderVolumeService,
    actionLabel: "restore a volume backup",
    path: `/backups/${backupId}/restore`,
    method: "POST",
    // Omitting volume_id makes Cinder create the destination instead of overwriting one.
    body: { restore: { name } },
    invalidates: ["/compute/backups", "/compute/volumes", "/compute"],
    successMessage: "Backup restore requested.",
    transform: (payload, status) => {
      const { restore } = restoreResponse.parse(payload);
      if (status !== 202 || restore.backup_id !== backupId || restore.volume_name !== name ||
        restore.volume_id === backup.volume_id || restore.volume_id === backupId) {
        throw new Error("Cinder did not acknowledge a restore to a new volume");
      }
      return { id: restore.volume_id, backupId, name };
    },
  });
  if (!result.ok && [400, 404, 408, 409, 422].includes(result.error.status ?? 0)) return {
    ...mutationFailure({
      ...result.error,
      message: "Cinder rejected the restore. A destination volume may have been created; check Volumes before trying again.",
    }, active),
    destinationMayExist: true,
  };
  if (!result.ok && result.error.status === 413) return mutationFailure({
    ...result.error, message: "The project does not have enough volume quota for this restore.",
  }, active);
  return result;
}
