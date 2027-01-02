"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { mutationErrorForStatus, mutationFailure, mutationSuccess, normalizeMutationProjectId } from "@/lib/mutations";
import { matchesCinderResourceName } from "./cinder-resource-name";
import { cinderVolumeFilters } from "./cinder-volume-filter";
import { cinderVolumeIdentity, getCinderVolumeReadContext, matchesCinderVolume } from "./cinder-volume-read.server";
import {
  createCinderPageCursor,
  parseCinderPageCursor,
  verifyCinderPageCursor,
} from "./cinder-page-cursor.server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const pageSize = 20;
const scopeSchema = z.object({ regionId: z.string().min(1), projectId: z.string().min(1) });
const displayValue = z.string().nullish().transform((value) => value ?? "");
const volume = cinderVolumeIdentity.extend({
  name: displayValue,
  description: displayValue,
  size: z.number().int().nonnegative(),
  volume_type: displayValue,
  volume_type_id: z.string().nullish(),
  availability_zone: z.string().nullish(),
  bootable: z.union([z.string(), z.boolean()]).nullish(),
  encrypted: z.boolean().nullish(),
  multiattach: z.boolean().nullish(),
  group_id: z.string().nullish(),
  consistencygroup_id: z.string().nullish(),
  attachments: z.array(z.object({
    attachment_id: displayValue,
    server_id: displayValue,
    device: displayValue,
  })),
});
const pageSchema = z.object({
  volumes: z.array(volume).max(pageSize + 1),
  volumes_links: z.array(z.object({ rel: z.string() })).nullish(),
});
const invalidPage = {
  code: "validation-failed",
  message: "Invalid volume page.",
  retryable: false,
} as const;

function volumePageRow({ ["os-vol-tenant-attr:tenant_id"]: _, ...row }: z.output<typeof volume>) {
  return row;
}

function volumeReadError(error: unknown) {
  return error instanceof OpenStackRequestError
    ? mutationErrorForStatus(error.status, "load volumes")
    : {
      code: error instanceof OpenStackConnectionError ? "network-error" : "invalid-response",
      message: "Could not load volumes.",
      retryable: true,
    } as const;
}

export async function getCinderVolumeAttachmentChoice(scope: unknown, id: unknown) {
  const expected = scopeSchema.safeParse(scope);
  const volumeId = cinderVolumeIdentity.shape.id.safeParse(id);
  if (!expected.success || !volumeId.success)
    return mutationFailure({ ...invalidPage, message: "Invalid volume lookup." });

  const context = await getCinderVolumeReadContext(expected.data);
  if (!context.ok) return context.result;
  const { active, read } = context;
  let volumes: ReturnType<typeof volumePageRow>[] = [];
  try {
    const result = await read("/" + volumeId.data);
    // Validate ownership before parsing display fields in a response we may discard.
    const identity = z.object({ volume: cinderVolumeIdentity }).parse(result).volume;
    if (matchesCinderVolume(identity, volumeId.data, active.projectId!)) {
      volumes = [volumePageRow(z.object({ volume }).parse(result).volume)];
    }
  } catch (error) {
    unstable_rethrow(error);
    if (!(error instanceof OpenStackRequestError && (error.status === 403 || error.status === 404)))
      return mutationFailure(volumeReadError(error), active);
  }
  return mutationSuccess({ scope: active, data: { volumes, nextCursor: null }, message: "Volumes loaded." });
}

export async function listCinderVolumePage(scope: unknown, cursor: unknown, filters: unknown = {}) {
  const expected = scopeSchema.safeParse(scope);
  const parsedFilters = cinderVolumeFilters.safeParse(filters);
  const pageCursor = parseCinderPageCursor(cursor);
  if (!expected.success || !parsedFilters.success || (cursor !== null && !pageCursor))
    return mutationFailure(invalidPage);

  const context = await getCinderVolumeReadContext(expected.data);
  if (!context.ok) return context.result;
  const { active, read } = context;
  const { name, status } = parsedFilters.data;
  const marker = pageCursor?.marker;
  const projectId = normalizeMutationProjectId(active.projectId);

  try {
    const binding = [
      "sunrise-cinder-project-volumes-v1",
      active.regionId!,
      projectId,
      status ?? "",
      name ?? "",
    ];
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor))
      return mutationFailure(invalidPage, active);

    const params = new URLSearchParams({ limit: String(pageSize + 1), sort: "created_at:desc,id:desc" });
    if (status) params.set("status", status);
    if (name) params.set("name", name);
    if (marker) params.set("marker", marker);
    const page = pageSchema.parse(await read(`/detail?${params}`));
    const seen = new Set(marker ? [marker] : []);
    for (const row of page.volumes) {
      const owner = row["os-vol-tenant-attr:tenant_id"];
      if ((owner != null && normalizeMutationProjectId(owner) !== projectId) ||
        (status && row.status !== status) ||
        (name && !matchesCinderResourceName(row.name, name)) ||
        seen.has(row.id)) {
        throw new Error("Unexpected volume in the project volume page.");
      }
      seen.add(row.id);
    }

    const volumes = page.volumes.slice(0, pageSize).map(volumePageRow);
    const more = page.volumes.length > pageSize || page.volumes_links?.some(({ rel }) => rel === "next");
    const next = volumes.at(-1)?.id;
    if (more && !next) throw new Error("Volume page has no continuation row.");
    return mutationSuccess({
      scope: active,
      data: { volumes, nextCursor: more && next ? createCinderPageCursor(binding, next) : null },
      message: "Volumes loaded.",
    });
  } catch (error) {
    unstable_rethrow(error);
    if (marker && error instanceof OpenStackRequestError && (error.status === 400 || error.status === 404))
      return mutationFailure({
        code: "not-found", message: "This volume page is no longer available.", retryable: false,
      }, active);
    return mutationFailure(volumeReadError(error), active);
  }
}
