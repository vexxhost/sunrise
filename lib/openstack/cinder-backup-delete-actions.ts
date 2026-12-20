"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { validationFailure } from "@/lib/mutation-input";
import { mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { cinderBackupInventoryPage, cinderBackupVolumeFilter } from "./cinder-backup-filter";
import { findCinderBackupInventoryEntry } from "./cinder-backup-inventory-lookup.server";
import { listCinderBackupPage } from "./cinder-backup-read-actions";
import { cinderResourceNameFilter } from "./cinder-resource-name";
import { retryableDeletionRead } from "./cinder-deletion-readback";
import { cinderVolumeService } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { cinderBackupDeletionBlocker } from "./storage-lifecycle";

const backupId = z.uuid().toLowerCase();
const deleteRequest = z.strictObject({ backupId, inventory: cinderBackupInventoryPage });
const deleteReference = z.object({ id: backupId, volumeId: cinderBackupVolumeFilter, name: cinderResourceNameFilter });

export async function deleteCinderBackup(scope: unknown, input: unknown) {
  const parsed = deleteRequest.safeParse(input);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Select one backup to delete.", retryable: false,
  });
  const { backupId, inventory } = parsed.data;
  const page = await listCinderBackupPage(scope, inventory.cursor, inventory.volumeId, inventory.status, inventory.name);
  if (!page.ok) return mutationFailure({ ...page.error, requestAttempted: false }, page.scope);
  const active = page.scope;
  const backup = page.data.backups.find(({ id }) => id === backupId);
  if (!backup) return validationFailure(active, "The selected backup is no longer on this page. Refresh Backups and try again.");
  const blocker = cinderBackupDeletionBlocker(backup);
  if (blocker) return validationFailure(active, blocker);

  const name = cinderResourceNameFilter.safeParse(backup.name ?? null).data ?? null;
  const result = await executeOpenStackMutation({
    scope: active,
    ...cinderVolumeService,
    actionLabel: "delete this backup",
    method: "DELETE",
    path: `/backups/${backupId}`,
    invalidates: ["/compute/backups", "/compute"],
    successMessage: "Backup deletion requested.",
    transform: (_payload, status) => {
      if (status !== 202) throw new Error("Cinder did not acknowledge backup deletion");
      return { id: backupId, sourceId: backup.volume_id, backupName: name };
    },
  });
  if (!result.ok && [400, 409, 422].includes(result.error.status ?? 0)) return mutationFailure({
    ...result.error,
    message: "Cinder rejected deletion. Check the backup's current status and dependencies in Backups before trying again.",
  }, active);
  return result;
}

export async function getCinderBackupDeleteStatus(scope: unknown, reference: unknown): Promise<MutationResult<OperationReadback>> {
  const target = deleteReference.safeParse(reference);
  if (!target.success) return mutationFailure({
    code: "validation-failed", message: "Invalid backup reference.", retryable: false,
  });
  const result = await findCinderBackupInventoryEntry(scope, target.data);
  if (!result.ok) return result;
  const backup = result.data;
  const checked = (data: OperationReadback) => mutationSuccess({ scope: result.scope, data, message: "Backup deletion status checked." });
  if (backup === "unverified") return checked("unverified");
  if (backup !== "not-listed") return checked(backup.status === "error_deleting" ? "failed" : "pending");

  // A rename can remove a backup from the filtered inventory without deleting it.
  try {
    await openstackRequest({
      ...cinderVolumeService, regionId: result.scope.regionId!, path: `/backups/${target.data.id}`, errorMode: "throw",
    });
    return checked("pending");
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    if (status === 404) return checked("succeeded");
    return mutationFailure({
      code: status === 401 || status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify backup deletion.", retryable: retryableDeletionRead(error),
    }, result.scope);
  }
}
