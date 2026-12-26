"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { microversionSupport } from "./capabilities";
import { discoverBlockStorageCapabilities } from "./capabilities-server";
import { MAX_CINDER_RESOURCE_NAME } from "./cinder-resource-name";
import {
  canRequestCinderTransfer,
  cinderTransferAcceptanceInput,
  cinderTransferId,
  cinderTransferKey,
  CINDER_TRANSFER_MICROVERSION,
} from "./cinder-transfer";
import {
  cinderVolumeId,
  cinderVolumeIdentity,
  cinderVolumeService,
  getCinderVolumeReadContext,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const scopeSchema = z.object({
  regionId: z.string().min(1),
  projectId: z.string().min(1),
});
const createInput = z.strictObject({
  volumeId: cinderVolumeId,
  name: z
    .string()
    .trim()
    .max(MAX_CINDER_RESOURCE_NAME)
    .refine(
      (value) =>
        !Array.from(value).some(
          (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
        ),
    ),
  includeSnapshots: z.boolean(),
});
const cancelInput = z.strictObject({
  id: cinderTransferId,
  volumeId: cinderVolumeId,
});
const volumeResponse = z.object({
  volume: cinderVolumeIdentity.extend({
    attachments: z.array(z.unknown()),
    encrypted: z.boolean(),
  }),
});
const pendingTransfer = z.object({
  id: cinderTransferId,
  volume_id: cinderVolumeId,
  source_project_id: z.string().min(1).nullable(),
  destination_project_id: z.null(),
  accepted: z.literal(false).nullable(),
});
const transferResponse = z.object({ transfer: pendingTransfer });
const createdResponse = z.object({
  transfer: pendingTransfer.extend({
    auth_key: cinderTransferKey,
    no_snapshots: z.boolean(),
    source_project_id: z.string().min(1),
    accepted: z.literal(false),
  }),
});
const acceptedResponse = z.object({
  transfer: z.object({
    id: cinderTransferId,
    volume_id: cinderVolumeId,
    destination_project_id: z.string().optional(),
    accepted: z.literal(true).optional(),
  }),
});
const volumeIdentityResponse = z.object({ volume: cinderVolumeIdentity });

function preflightFailure(
  scope: MutationScope | undefined,
  message: string,
  code: "validation-failed" | "not-found" | "conflict" = "validation-failed",
) {
  return mutationFailure(
    { code, message, retryable: false, requestAttempted: false },
    scope,
  );
}

async function transferScope(scope: MutationScope) {
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context;
  const { active } = context;

  try {
    const support = microversionSupport(
      await discoverBlockStorageCapabilities(active.regionId!),
      CINDER_TRANSFER_MICROVERSION,
      "Volume transfers",
    );
    if (!support.requestedMicroversion)
      return {
        ok: false as const,
        result: mutationFailure(
          {
            code: "service-unavailable",
            message: "Could not verify volume transfer support in this region.",
            retryable: support.status === "unknown",
            requestAttempted: false,
          },
          active,
        ),
      };

    const apiVersion = `volume ${support.requestedMicroversion}`;
    const readVolume = (volumeId: string) =>
      openstackRequest({
        ...cinderVolumeService,
        regionId: active.regionId!,
        apiVersion,
        path: `/volumes/${volumeId}`,
        errorMode: "throw",
      });
    return { ok: true as const, active, readVolume, apiVersion };
  } catch (error) {
    return { ok: false as const, result: transferReadFailure(active, error) };
  }
}

async function transferContext(scope: MutationScope, volumeId: string) {
  const context = await transferScope(scope);
  if (!context.ok) return context;
  const { active, apiVersion, readVolume } = context;
  const read = () => readVolume(volumeId);
  try {
    const volume = volumeResponse.safeParse(await read()).data?.volume;
    if (!volume || !matchesCinderVolume(volume, volumeId, active.projectId)) {
      return {
        ok: false as const,
        result: preflightFailure(
          active,
          "Could not verify the volume in this project.",
          "not-found",
        ),
      };
    }
    return {
      ok: true as const,
      active,
      read,
      volume,
      apiVersion,
    };
  } catch (error) {
    return { ok: false as const, result: transferReadFailure(active, error) };
  }
}

function transferReadFailure(scope: MutationScope, error: unknown) {
  unstable_rethrow(error);
  const details =
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "verify this volume transfer")
      : {
          code: "service-error" as const,
          message:
            "Could not verify this volume transfer. Refresh and try again.",
          retryable: true,
        };
  return mutationFailure({ ...details, requestAttempted: false }, scope);
}

function transferWriteResult<T>(
  result: MutationResult<T>,
  action: "create" | "cancel",
) {
  if (result.ok || result.error.status === undefined) return result;
  const message = [400, 409, 422].includes(result.error.status)
    ? `Cinder rejected the request to ${action} this transfer. Check the volume and any snapshot dependencies before trying again.`
    : mutationErrorForStatus(
        result.error.status,
        `${action} this volume transfer`,
      ).message;
  return mutationFailure({ ...result.error, message }, result.scope);
}

export async function createCinderTransfer(scope: unknown, input: unknown) {
  const expected = scopeSchema.safeParse(scope);
  const parsed = createInput.safeParse(input);
  if (!expected.success || !parsed.success)
    return preflightFailure(undefined, "Invalid volume transfer request.");
  const { volumeId, name, includeSnapshots } = parsed.data;
  const context = await transferContext(expected.data, volumeId);
  if (!context.ok) return context.result;
  const { active, volume, apiVersion } = context;
  if (!canRequestCinderTransfer(volume)) {
    return preflightFailure(
      active,
      "Only available, detached, unencrypted volumes can be transferred here.",
      "conflict",
    );
  }

  return transferWriteResult(
    await executeOpenStackMutation({
      ...cinderVolumeService,
      scope: active,
      apiVersion,
      method: "POST",
      path: "/volume-transfers",
      actionLabel: "create this volume transfer",
      body: {
        transfer: {
          volume_id: volumeId,
          ...(name ? { name } : {}),
          no_snapshots: !includeSnapshots,
        },
      },
      successMessage: "Transfer request created.",
      transform: (payload, status) => {
        const transfer = createdResponse.safeParse(payload).data?.transfer;
        if (
          status !== 202 ||
          !transfer ||
          transfer.volume_id !== volumeId ||
          normalizeMutationProjectId(transfer.source_project_id) !==
            normalizeMutationProjectId(active.projectId) ||
          transfer.no_snapshots === includeSnapshots
        ) {
          // Never attach a parse error or the credential-bearing payload to an error.
          throw new Error("Cinder did not confirm the requested transfer");
        }
        return { id: transfer.id, authKey: transfer.auth_key };
      },
    }),
    "create",
  );
}

export async function cancelCinderTransfer(scope: unknown, input: unknown) {
  const expected = scopeSchema.safeParse(scope);
  const parsed = cancelInput.safeParse(input);
  if (!expected.success || !parsed.success)
    return preflightFailure(undefined, "Invalid volume transfer reference.");
  const { id, volumeId } = parsed.data;
  const context = await transferContext(expected.data, volumeId);
  if (!context.ok) return context.result;
  const { active, volume, apiVersion, read } = context;
  if (volume.status !== "awaiting-transfer") {
    return preflightFailure(
      active,
      "This volume is no longer awaiting transfer.",
      "conflict",
    );
  }

  const path = `/volume-transfers/${id}`;
  try {
    const transfer = transferResponse.safeParse(
      await openstackRequest({
        ...cinderVolumeService,
        regionId: active.regionId!,
        apiVersion,
        path,
        errorMode: "throw",
      }),
    ).data?.transfer;
    if (
      !transfer ||
      transfer.id !== id ||
      transfer.volume_id !== volumeId ||
      (transfer.source_project_id !== null &&
        normalizeMutationProjectId(transfer.source_project_id) !==
          normalizeMutationProjectId(active.projectId))
    ) {
      return preflightFailure(
        active,
        "Could not verify the pending transfer in this project.",
        "not-found",
      );
    }
  } catch (error) {
    return transferReadFailure(active, error);
  }

  const submitted = transferWriteResult(
    await executeOpenStackMutation({
      ...cinderVolumeService,
      scope: active,
      apiVersion,
      method: "DELETE",
      path,
      actionLabel: "cancel this volume transfer",
      successMessage: "Transfer cancellation requested.",
      transform: (_, status) => {
        if (status !== 202)
          throw new Error("Cinder did not acknowledge transfer cancellation");
        return null;
      },
    }),
    "cancel",
  );
  if (!submitted.ok) return submitted;

  // Absence alone can also mean the recipient already accepted the transfer.
  const [transfer, current] = await Promise.allSettled([
    openstackRequest({
      ...cinderVolumeService,
      regionId: active.regionId!,
      apiVersion,
      path,
      errorMode: "throw",
    }),
    read(),
  ]);
  const currentVolume =
    current.status === "fulfilled"
      ? volumeResponse.safeParse(current.value).data?.volume
      : undefined;
  const confirmed =
    transfer.status === "rejected" &&
    transfer.reason instanceof OpenStackRequestError &&
    transfer.reason.status === 404 &&
    currentVolume?.status === "available" &&
    matchesCinderVolume(currentVolume, volumeId, active.projectId);
  return mutationSuccess({
    ...submitted,
    data: { confirmed },
    message: confirmed
      ? "Transfer canceled. The volume is available in this project."
      : submitted.message,
  });
}

async function confirmsTransferOwnership(
  active: MutationScope,
  volumeId: string,
  readVolume: () => Promise<unknown>,
) {
  try {
    const volume = volumeIdentityResponse.safeParse(await readVolume()).data
      ?.volume;
    return Boolean(
      volume &&
      volume.status !== "awaiting-transfer" &&
      matchesCinderVolume(volume, volumeId, active.projectId),
    );
  } catch (error) {
    unstable_rethrow(error);
    return false;
  }
}

export async function acceptCinderTransfer(scope: unknown, input: unknown) {
  const expected = scopeSchema.safeParse(scope);
  const parsed = cinderTransferAcceptanceInput.safeParse(input);
  if (!expected.success || !parsed.success) {
    return preflightFailure(
      undefined,
      "Enter a valid transfer ID and one-time key.",
    );
  }
  const { id, authKey } = parsed.data;
  const context = await transferScope(expected.data);
  if (!context.ok) return context.result;
  const { active, apiVersion, readVolume } = context;

  // The pending transfer is owned by the donor. Only Cinder can validate the key in the recipient's scope.
  const submitted = await executeOpenStackMutation({
    ...cinderVolumeService,
    scope: active,
    apiVersion,
    method: "POST",
    path: `/volume-transfers/${id}/accept`,
    actionLabel: "accept this volume transfer",
    // The raw-body path rejects redirects so the one-time key cannot be forwarded elsewhere.
    rawBody: {
      contentType: "application/json",
      text: JSON.stringify({ accept: { auth_key: authKey } }),
    },
    successMessage: "Transfer acceptance requested.",
    transform: (payload, status) => {
      const transfer = acceptedResponse.safeParse(payload).data?.transfer;
      if (
        status !== 202 ||
        !transfer ||
        transfer.id !== id ||
        (transfer.destination_project_id !== undefined &&
          normalizeMutationProjectId(transfer.destination_project_id) !==
            normalizeMutationProjectId(active.projectId))
      ) {
        throw new Error(
          "Cinder did not acknowledge the requested transfer acceptance",
        );
      }
      return transfer.volume_id;
    },
  });
  if (!submitted.ok) {
    const { error } = submitted;
    if (error.status === undefined) return submitted;
    const message =
      error.status === 413
        ? "Check the receiving project's volume and snapshot quotas before trying again."
        : [400, 404, 409, 422].includes(error.status)
          ? "Cinder could not accept this transfer. Check the ID and key, and confirm with the donor that the request is still pending."
          : mutationErrorForStatus(error.status, "accept this volume transfer")
              .message;
    return mutationFailure({ ...error, message }, submitted.scope);
  }
  const volumeId = submitted.data;
  const confirmed = await confirmsTransferOwnership(active, volumeId, () =>
    readVolume(volumeId),
  );
  return mutationSuccess({ ...submitted, data: { volumeId, confirmed } });
}

export async function checkCinderTransferOwnership(
  scope: unknown,
  volumeId: unknown,
) {
  const expected = scopeSchema.safeParse(scope);
  const id = cinderVolumeId.safeParse(volumeId);
  if (!expected.success || !id.success) {
    return preflightFailure(undefined, "Invalid received volume reference.");
  }
  const context = await transferScope(expected.data);
  if (!context.ok) return context.result;
  const { active, readVolume } = context;
  const confirmed = await confirmsTransferOwnership(active, id.data, () =>
    readVolume(id.data),
  );
  return mutationSuccess({
    scope: active,
    data: { confirmed },
    message: "Volume ownership checked.",
  });
}
