"use server";

import { z } from "zod";
import { unstable_rethrow } from "next/navigation";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  createCinderPageCursor,
  parseCinderPageCursor,
  verifyCinderPageCursor,
} from "./cinder-page-cursor.server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { matchesCinderResourceName } from "./cinder-resource-name";
import { cinderSnapshotFilters } from "./cinder-snapshot-filter";

const pageSize = 20;
const uuid = z.uuid().toLowerCase();
const scopeSchema = z.object({
  regionId: z.string().min(1),
  projectId: z.string().min(1),
});
const pageSchema = z.object({
  snapshots: z
    .array(
      z.object({
        id: uuid,
        volume_id: uuid,
        name: z.string().nullish(),
        description: z.string().nullish(),
        status: z.string().min(1),
        created_at: z.string(),
        size: z.number().int().nonnegative(),
        "os-extended-snapshot-attributes:project_id": z.string().nullish(),
      }),
    )
    .max(pageSize + 1),
  snapshots_links: z.array(z.object({ rel: z.string() })).nullish(),
});

export async function listCinderSnapshotPage(
  scope: unknown,
  cursor: unknown,
  filters: unknown = {},
) {
  const expected = scopeSchema.safeParse(scope);
  const parsedFilters = cinderSnapshotFilters.safeParse(filters);
  const pageCursor = parseCinderPageCursor(cursor);
  const marker = pageCursor?.marker;
  const invalidPage = {
    code: "validation-failed",
    message: "Invalid snapshot page.",
    retryable: false,
  } as const;
  if (
    !expected.success ||
    !parsedFilters.success ||
    (cursor !== null && !pageCursor)
  ) {
    return mutationFailure(invalidPage);
  }

  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  const projectId = normalizeMutationProjectId(active.projectId);
  const { volumeId, name, status } = parsedFilters.data;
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
    const binding = [
      "sunrise-cinder-project-snapshots-v1",
      regionId,
      projectId,
      volumeId ?? "",
      status ?? "",
      name ?? "",
    ];
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor)) {
      return mutationFailure(invalidPage, active);
    }

    const params = new URLSearchParams();
    if (volumeId) params.set("volume_id", volumeId);
    params.set("limit", String(pageSize + 1));
    params.set("sort", "created_at:desc,id:desc");
    if (status) params.set("status", status);
    if (name) params.set("name", name);
    if (marker) params.set("marker", marker);
    const page = pageSchema.parse(
      await openstackRequest({
        regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: "volume 3.0",
        path: `/snapshots/detail?${params}`,
        errorMode: "throw",
      }),
    );
    const seen = new Set(marker ? [marker] : []);
    for (const snapshot of page.snapshots) {
      const owner = snapshot["os-extended-snapshot-attributes:project_id"];
      if (
        (volumeId !== null && snapshot.volume_id !== volumeId) ||
        (status !== null && snapshot.status !== status) ||
        (name !== null && !matchesCinderResourceName(snapshot.name, name)) ||
        (owner != null && normalizeMutationProjectId(owner) !== projectId) ||
        seen.has(snapshot.id)
      ) {
        throw new Error("Unexpected snapshot in the project snapshot page.");
      }
      seen.add(snapshot.id);
    }

    const snapshots = page.snapshots.slice(0, pageSize);
    const more =
      page.snapshots.length > pageSize ||
      page.snapshots_links?.some(({ rel }) => rel === "next");
    const next = snapshots.at(-1)?.id;
    if (more && !next)
      throw new Error("Snapshot page has no continuation row.");

    return mutationSuccess({
      data: {
        snapshots: snapshots.map(({ id, name, description, volume_id, size, status, created_at }) => ({
          id,
          name,
          description,
          volume_id,
          size,
          status,
          created_at,
        })),
        // Use the last displayed row, never a URL from a Cinder response.
        nextCursor: more && next ? createCinderPageCursor(binding, next) : null,
      },
      message: "Volume snapshots loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    if (marker && error instanceof OpenStackRequestError && (error.status === 400 || error.status === 404))
      return mutationFailure({
        code: "not-found",
        message: "This snapshot page is no longer available.",
        retryable: false,
      }, active);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "load volume snapshots")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not load volume snapshots.",
            retryable: true,
          },
      active,
    );
  }
}
