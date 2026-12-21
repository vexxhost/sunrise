"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { validationFailure } from "@/lib/mutation-input";
import { mutationFailure, mutationSuccess, type MutationResult, type MutationScope } from "@/lib/mutations";
import { guardMutationContext } from "@/lib/mutation-context";
import type { BatchOperationObservation, OperationReadback } from "@/lib/operation-messages";
import { CINDER_BACKUP_PAGE_SIZE, cinderBackupInventoryPage, cinderBackupVolumeFilter, type CinderBackupInventoryPage } from "./cinder-backup-filter";
import { findCinderBackupInventoryEntry } from "./cinder-backup-inventory-lookup.server";
import { listCinderBackupPage } from "./cinder-backup-read-actions";
import { cinderResourceNameFilter } from "./cinder-resource-name";
import { volumeBackupDeleteBatchTargets, volumeBackupDeleteReceipt, type VolumeBackupDeleteBatchTarget } from "./cinder-deletion-receipts";
import { retryableDeletionRead } from "./cinder-deletion-readback";
import { classifyCinderDeletionSubmission, type CinderDeletionIssue } from "./cinder-deletion-submission";
import { cinderVolumeService } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { cinderBackupDeletionBlocker } from "./storage-lifecycle";

const backupId = z.uuid().toLowerCase();
const scopeSchema = z.object({ regionId: z.string().min(1), projectId: z.string().min(1) });
const deleteRequest = z.strictObject({ backupId, inventory: cinderBackupInventoryPage });
const deleteBatchRequest = z.strictObject({
  backupIds: z.array(backupId).min(2).max(CINDER_BACKUP_PAGE_SIZE)
    .refine((ids) => new Set(ids).size === ids.length),
  inventory: cinderBackupInventoryPage,
});
const deleteReference = z.object({ id: backupId, volumeId: cinderBackupVolumeFilter, name: cinderResourceNameFilter });
const concurrentBackupRequests = 4;
type InventoryBackup = Extract<Awaited<ReturnType<typeof listCinderBackupPage>>, { ok: true }>["data"]["backups"][number];

async function getBackupDeleteSelection(scope: unknown, ids: string[], inventory: CinderBackupInventoryPage) {
  const page = await listCinderBackupPage(scope, inventory.cursor, inventory.volumeId, inventory.status, inventory.name);
  if (!page.ok) return mutationFailure({ ...page.error, requestAttempted: false }, page.scope);
  const active = page.scope;
  const rows = new Map(page.data.backups.map((row) => [row.id, row]));
  const selected: InventoryBackup[] = [];
  for (const id of ids) {
    const backup = rows.get(id);
    if (!backup) return validationFailure(active, "A selected backup is no longer on this page. Refresh Backups and try again.");
    const blocker = cinderBackupDeletionBlocker(backup);
    if (blocker) return validationFailure(active, ids.length === 1 ? blocker : `${backup.name?.trim() || id}: ${blocker}`);
    selected.push(backup);
  }
  return mutationSuccess({ data: selected, scope: active, message: "Backup selection checked." });
}

export async function deleteCinderBackup(scope: unknown, input: unknown) {
  const parsed = deleteRequest.safeParse(input);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Select one backup to delete.", retryable: false,
  });
  const selection = await getBackupDeleteSelection(scope, [parsed.data.backupId], parsed.data.inventory);
  if (!selection.ok) return selection;
  return submitBackupDelete(selection.scope, selection.data[0]);
}

async function submitBackupDelete(active: MutationScope, backup: InventoryBackup) {
  const backupId = backup.id;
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

export async function deleteCinderBackupBatch(scope: unknown, input: unknown) {
  const parsed = deleteBatchRequest.safeParse(input);
  if (!parsed.success) return mutationFailure({
    code: "validation-failed", message: "Select distinct backups from the current page.", retryable: false,
  });
  const selection = await getBackupDeleteSelection(scope, parsed.data.backupIds, parsed.data.inventory);
  if (!selection.ok) return selection;
  const { scope: active, data: selected } = selection;
  const accepted: VolumeBackupDeleteBatchTarget[] = [];
  const issues: { resource: string; state: CinderDeletionIssue["state"]; message: string }[] = [];
  for (let offset = 0; offset < selected.length; offset += concurrentBackupRequests) {
    const group = selected.slice(offset, offset + concurrentBackupRequests);
    const results = await Promise.allSettled(group.map((backup) => submitBackupDelete(active, backup)));
    for (const [index, response] of results.entries()) {
      const { id } = group[index];
      const submission = classifyCinderDeletionSubmission(response, active);
      if (submission.state === "accepted") {
        const { result } = submission;
        const requestId = volumeBackupDeleteReceipt.shape.requestId.safeParse(result.requestId).data;
        accepted.push({ ...result.data, requestId });
      } else {
        issues.push({
          resource: id,
          state: submission.state,
          message: submission.state === "rejected"
            ? submission.message
            : "Could not confirm submission. Check Backups before retrying.",
        });
      }
    }
  }
  return mutationSuccess({ data: accepted, issues, scope: active, message: "Backup deletion requests checked." });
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

export async function getCinderBackupDeleteBatchStatus(scope: unknown, reference: unknown): Promise<MutationResult<BatchOperationObservation[]>> {
  const expected = scopeSchema.safeParse(scope);
  const parsed = volumeBackupDeleteBatchTargets.safeParse(reference);
  if (!expected.success || !parsed.success || parsed.data.some(({ outcome }) => outcome)) return mutationFailure({
    code: "validation-failed", message: "Invalid backup deletion batch.", retryable: false,
  });
  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;

  const active = guarded.context.scope;
  const observations: BatchOperationObservation[] = [];
  for (let offset = 0; offset < parsed.data.length; offset += concurrentBackupRequests) {
    const group = parsed.data.slice(offset, offset + concurrentBackupRequests);
    await Promise.all(group.map(async ({ id, requestId, sourceId, backupName }) => {
      const result = await getCinderBackupDeleteStatus(active, { id, volumeId: sourceId, name: backupName });
      if (result.ok) {
        const outcome = result.data;
        if (outcome === "succeeded" || outcome === "failed" || outcome === "unverified") observations.push({ id, requestId, outcome });
      } else if (!result.error.retryable && !["authentication-required", "context-changed"].includes(result.error.code)) {
        observations.push({ id, requestId, outcome: "unverified" });
      }
    }));
  }
  return mutationSuccess({ data: observations, scope: active, message: "Backup deletion batch checked." });
}
