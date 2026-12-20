"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { validationFailure } from "@/lib/mutation-input";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { listCinderBackupPage } from "./cinder-backup-read-actions";
import { MAX_CINDER_RESOURCE_NAME } from "./cinder-resource-name";
import { cinderVolumeSize } from "./cinder-volume-extend-receipt";
import { cinderVolumeId, cinderVolumeIdentity, cinderVolumeService, getCinderVolumeReadContext, matchesCinderVolume } from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";
import { isAvailableDetachedVolume } from "./storage-lifecycle";

const scopeSchema = z.object({ regionId: z.string().min(1), projectId: z.string().min(1) });
const backupId = z.uuid().toLowerCase();
const backupName = z.string().trim().min(1).max(MAX_CINDER_RESOURCE_NAME);
const backupSource = z.object({
  volume: cinderVolumeIdentity.extend({ attachments: z.array(z.unknown()), size: cinderVolumeSize }),
});
const backupCreate = z.object({
  volumeId: cinderVolumeId,
  size: cinderVolumeSize,
  name: backupName,
  description: z.string().trim().max(255).optional(),
});
const backupCreated = z.object({ backup: z.object({ id: backupId }) });
const backupReference = z.object({ id: backupId, volumeId: cinderVolumeId, name: backupName });

export async function createCinderBackup(scope: unknown, input: unknown): Promise<MutationResult<{
  id: string; volumeId: string; name: string;
}>> {
  const expected = scopeSchema.safeParse(scope);
  const parsed = backupCreate.safeParse(input);
  if (!expected.success || !parsed.success) return mutationFailure({
    code: "validation-failed", message: "Enter a valid backup name and select a source volume.", retryable: false,
  });

  const { volumeId, size, name, description } = parsed.data;
  const context = await getCinderVolumeReadContext(expected.data);
  if (!context.ok) return context.result;
  const { active, read } = context;
  try {
    const { volume } = backupSource.parse(await read(`/${volumeId}`));
    if (!matchesCinderVolume(volume, volumeId, active.projectId)) return mutationFailure({
      code: "not-found", message: "Could not verify the source volume in this project.", retryable: false,
    }, active);
    if (!isAvailableDetachedVolume(volume) || volume.size !== size) return validationFailure(
      active, "The source volume must still be available, detached, and the size you reviewed. Refresh and try again.",
    );
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure({
      ...(error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "inspect the source volume")
        : { code: "service-error", message: "Could not verify the source volume. Refresh and try again.", retryable: true } as const),
      requestAttempted: false,
    }, active);
  }

  const result = await executeOpenStackMutation({
    scope: active,
    ...cinderVolumeService,
    actionLabel: "create a volume backup",
    method: "POST",
    path: "/backups",
    body: { backup: { volume_id: volumeId, name, description: description || undefined, force: false, incremental: false } },
    invalidates: ["/compute/backups", "/compute/volumes", `/compute/volumes/${volumeId}`],
    successMessage: "Backup creation requested.",
    transform: (payload, status) => {
      if (status !== 202) throw new Error("Cinder did not acknowledge a backup operation");
      return { id: backupCreated.parse(payload).backup.id, volumeId, name };
    },
  });
  if (!result.ok && [400, 409, 422].includes(result.error.status ?? 0)) {
    return mutationFailure({
      ...result.error,
      message: "Cinder rejected backup creation. Check the source volume and contact your cloud operator if the problem persists.",
    }, active);
  }
  if (!result.ok && result.error.status === 413) return mutationFailure({
    ...result.error, message: "The project does not have enough backup quota for this volume.",
  }, active);
  return result;
}

export async function getCinderBackupCreateStatus(scope: unknown, reference: unknown): Promise<MutationResult<OperationReadback>> {
  const target = backupReference.safeParse(reference);
  if (!target.success) return mutationFailure({
    code: "validation-failed", message: "Invalid backup reference.", retryable: false,
  });
  const { id, volumeId, name } = target.data;
  // The token-scoped list excludes other projects even when the owner attribute is hidden.
  const result = await listCinderBackupPage(scope, null, volumeId, null, name);
  if (!result.ok) return result;
  const backup = result.data.backups.find((row) => row.id === id && row.volume_id === volumeId);
  const status = backup?.status;
  const data = status === "available" ? "succeeded" : status === "error" ? "failed"
    : status === "creating" || !backup ? "pending" : "unverified";
  return mutationSuccess({ scope: result.scope, data, message: "Backup creation status checked." });
}
