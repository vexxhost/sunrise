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
import { microversionSupport } from "./capabilities";
import { discoverBlockStorageCapabilities } from "./capabilities-server";
import { CINDER_TRANSFER_MICROVERSION } from "./cinder-transfer";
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
const uuid = z.uuid().toLowerCase();
const transferPage = z.object({
  transfers: z
    .array(
      z.object({
        id: uuid,
        volume_id: uuid,
        name: z.string().nullish(),
        created_at: z.string().nullish(),
        no_snapshots: z.boolean().nullable(),
        source_project_id: z.string().min(1).nullable(),
        destination_project_id: z.null(),
        accepted: z.literal(false).nullable(),
      }),
    )
    .max(pageSize + 1),
  transfers_links: z.array(z.object({ rel: z.string() })).nullish(),
});

const invalidPage = {
  code: "validation-failed",
  message: "Invalid volume transfer page.",
  retryable: false,
} as const;
const unavailable = {
  code: "service-unavailable",
  message: "Volume transfers are unavailable in this region.",
  retryable: false,
} as const;

export async function listCinderTransferPage(scope: unknown, cursor: unknown) {
  const expected = scopeSchema.safeParse(scope);
  const pageCursor = parseCinderPageCursor(cursor);
  if (!expected.success || (cursor !== null && !pageCursor))
    return mutationFailure(invalidPage);

  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;
  const { scope: active } = guarded.context;
  const regionId = active.regionId!;
  const projectId = normalizeMutationProjectId(active.projectId);
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId))
    return mutationFailure(unavailable, active);

  try {
    const binding = [
      "sunrise-cinder-project-volume-transfers-v1",
      regionId,
      projectId,
    ];
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor))
      return mutationFailure(invalidPage, active);

    const capability = microversionSupport(
      await discoverBlockStorageCapabilities(regionId),
      CINDER_TRANSFER_MICROVERSION,
      "Volume transfer pagination",
    );
    if (capability.status === "unsupported")
      return mutationFailure(unavailable, active);
    if (!capability.requestedMicroversion)
      return mutationFailure(
        {
          code: "service-unavailable",
          message:
            "Could not verify volume transfer support. Try again shortly.",
          retryable: true,
        },
        active,
      );

    const params = new URLSearchParams({
      limit: String(pageSize + 1),
      sort: "created_at:desc,id:desc",
    });
    const marker = pageCursor?.marker;
    if (marker) params.set("marker", marker);
    // Without all_tenants, Cinder filters on the volume's current project.
    // Legacy pending requests can have a null source_project_id.
    const page = transferPage.parse(
      await openstackRequest({
        serviceType: "volumev3",
        serviceName: "cinder",
        regionId,
        apiVersion: `volume ${capability.requestedMicroversion}`,
        path: `/volume-transfers/detail?${params}`,
        errorMode: "throw",
      }),
    );
    const seen = new Set(marker ? [marker] : []);
    for (const transfer of page.transfers) {
      if (
        (transfer.source_project_id !== null &&
          normalizeMutationProjectId(transfer.source_project_id) !==
            projectId) ||
        seen.has(transfer.id)
      )
        throw new Error("Unexpected row in the project volume transfer page.");
      seen.add(transfer.id);
    }

    const transfers = page.transfers
      .slice(0, pageSize)
      .map(({ id, volume_id, name, created_at, no_snapshots }) => ({
        id,
        volume_id,
        name,
        created_at,
        no_snapshots,
      }));
    const more =
      page.transfers.length > pageSize ||
      page.transfers_links?.some(({ rel }) => rel === "next");
    const next = transfers.at(-1)?.id;
    if (more && !next)
      throw new Error("Transfer page has no continuation row.");

    return mutationSuccess({
      scope: active,
      data: {
        transfers,
        nextCursor: more && next ? createCinderPageCursor(binding, next) : null,
      },
      message: "Volume transfers loaded.",
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? error.status === 404 || error.status === 406
          ? unavailable
          : mutationErrorForStatus(error.status, "list volume transfers")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not load volume transfers. Try again shortly.",
            retryable: true,
          },
      active,
    );
  }
}
