"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { parseInput, validationFailure } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationFailure,
  type MutationScope,
} from "@/lib/mutations";
import { microversionSupport } from "./capabilities";
import { discoverBlockStorageCapabilities } from "./capabilities-server";
import {
  CINDER_VOLUME_METADATA_ETAG_MICROVERSION,
  volumeMetadataSchema,
} from "./cinder-volume-metadata";
import {
  cinderVolumeId,
  cinderVolumeIdentity,
  cinderVolumeService,
  getCinderVolumeReadContext,
  matchesCinderVolume,
} from "./cinder-volume-read.server";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { canEditVolume } from "./storage-lifecycle";

const etagSchema = z
  .string()
  .length(32)
  .regex(/^[a-f0-9]+$/);
const volumeResponse = z.object({ volume: cinderVolumeIdentity });
const metadataResponse = z.object({ metadata: z.unknown() });
const metadataRead = z.object({
  body: z.unknown(),
  etag: z.string().nullable(),
});
const metadataUpdate = z.object({
  volumeId: cinderVolumeId,
  etag: etagSchema,
  entries: volumeMetadataSchema,
});

function readFailure(scope: MutationScope, error: unknown): MutationFailure {
  unstable_rethrow(error);
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "read the volume metadata")
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message:
            "Could not verify the volume metadata. Refresh and try again.",
          retryable: true,
        },
    scope,
  );
}

async function verifiedMetadataContext(scope: MutationScope, volumeId: string) {
  const context = await getCinderVolumeReadContext(scope);
  if (!context.ok) return context;

  const { active } = context;
  const regionId = active.regionId!;
  try {
    const support = microversionSupport(
      await discoverBlockStorageCapabilities(regionId),
      CINDER_VOLUME_METADATA_ETAG_MICROVERSION,
      "Conditional volume metadata updates",
    );
    if (support.status !== "supported" || !support.requestedMicroversion) {
      return {
        ok: false,
        result: mutationFailure(
          {
            code: "service-unavailable",
            message:
              "Conditional volume metadata updates are unavailable in this region.",
            retryable: support.status === "unknown",
          },
          active,
        ),
      } as const;
    }

    const request = {
      ...cinderVolumeService,
      regionId,
      apiVersion: `volume ${support.requestedMicroversion}`,
      errorMode: "throw",
    } as const;
    const path = `/volumes/${volumeId}`;
    const { volume } = volumeResponse.parse(
      await openstackRequest({ ...request, path }),
    );
    if (!matchesCinderVolume(volume, volumeId, active.projectId)) {
      return {
        ok: false,
        result: mutationFailure(
          {
            code: "not-found",
            message: "Could not verify the volume in this project.",
            retryable: false,
          },
          active,
        ),
      } as const;
    }
    if (!canEditVolume(volume)) {
      return {
        ok: false,
        result: mutationFailure(
          {
            code: "conflict",
            message: "Wait for the volume to finish its current operation.",
            retryable: true,
          },
          active,
        ),
      } as const;
    }
    return { ok: true, active, request, path } as const;
  } catch (error) {
    return { ok: false, result: readFailure(active, error) } as const;
  }
}

export async function readCinderVolumeMetadata(
  scope: MutationScope,
  id: unknown,
) {
  const parsed = parseInput(cinderVolumeId, id, scope);
  if (!parsed.ok) return parsed.result;
  const context = await verifiedMetadataContext(scope, parsed.value);
  if (!context.ok) return context.result;

  const { active, request, path } = context;
  try {
    const { body, etag } = metadataRead.parse(
      await openstackRequest({
        ...request,
        path: `${path}/metadata`,
        parseJson: (text, headers) => ({
          body: JSON.parse(text),
          etag: headers.get("etag"),
        }),
      }),
    );
    const version = etagSchema.safeParse(
      etag?.startsWith('"') && etag.endsWith('"') ? etag.slice(1, -1) : etag,
    );
    if (!version.success) {
      return mutationFailure(
        {
          code: "service-unavailable",
          message:
            "Cinder did not supply a valid metadata version. Editing is unavailable.",
          retryable: true,
        },
        active,
      );
    }

    const { metadata } = metadataResponse.parse(body);
    if (
      metadata == null ||
      typeof metadata !== "object" ||
      Array.isArray(metadata)
    ) {
      throw new Error("Invalid Cinder volume metadata.");
    }
    const original = Object.entries(metadata).map(([key, value]) => ({
      key,
      value,
    }));
    const entries = volumeMetadataSchema.safeParse(original);
    if (
      !entries.success ||
      entries.data.some(({ key }, i) => key !== original[i].key)
    ) {
      return validationFailure(
        active,
        "The existing metadata cannot be edited without changing unsupported entries.",
      );
    }
    return mutationSuccess({
      data: { entries: entries.data, etag: version.data },
      scope: active,
      message: "Volume metadata loaded.",
    });
  } catch (error) {
    return readFailure(active, error);
  }
}

export async function replaceCinderVolumeMetadata(
  scope: MutationScope,
  input: unknown,
) {
  const parsed = parseInput(metadataUpdate, input, scope);
  if (!parsed.ok) return parsed.result;
  const { volumeId, entries, etag } = parsed.value;
  const context = await verifiedMetadataContext(scope, volumeId);
  if (!context.ok) return context.result;
  const { active, request, path } = context;
  return executeOpenStackMutation({
    ...cinderVolumeService,
    apiVersion: request.apiVersion,
    actionLabel: "edit this volume's metadata",
    scope: active,
    path: `${path}/metadata`,
    method: "PUT",
    headers: { "If-Match": `"${etag}"` },
    body: {
      metadata: Object.fromEntries(
        entries.map(({ key, value }) => [key, value]),
      ),
    },
    invalidates: ["/compute/volumes", `/compute/volumes/${volumeId}`],
    successMessage: "Volume metadata saved.",
  });
}
