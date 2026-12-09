"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationResult,
} from "@/lib/mutations";
import {
  glanceImageId,
  glanceImageRead,
  glanceNextImageMarker,
  type GlanceImageReadScope,
} from "./glance-image-read";
import {
  glanceMemberProjectId,
  type GlanceImageMember,
  type GlanceImageSharing,
  type GlanceImageSharingChange,
  type GlanceIncomingShare,
  type GlanceIncomingSharesPage,
} from "./glance-image-sharing";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";

const service = { serviceType: "image", serviceName: "glance" } as const;
const imageSchema = z.object({
  id: glanceImageId,
  owner: glanceMemberProjectId,
  visibility: z.string(),
  status: z.string(),
});
const memberSchema = z.object({
  image_id: glanceImageId,
  member_id: glanceMemberProjectId,
  status: z.enum(["pending", "accepted", "rejected"]),
});
const membersSchema = z.object({ members: z.array(memberSchema) });
const incomingPageSize = 25;
const membershipConcurrency = 5;
const incomingPageSchema = z.object({
  images: z.array(imageSchema.extend({
    owner: glanceMemberProjectId.nullable(),
    name: z.string().nullish(),
  })).max(incomingPageSize),
  next: z.string().min(1).nullish(),
});
const changeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("grant"), projectId: glanceMemberProjectId }),
  z.strictObject({ kind: z.literal("revoke"), projectId: glanceMemberProjectId }),
  z.strictObject({
    kind: z.literal("respond"),
    status: z.enum(["accepted", "rejected"]),
  }),
]);

async function readSharingTarget(scope: GlanceImageReadScope, id: string) {
  const read = await glanceImageRead(scope);
  const imagePath = `/v2/images/${id}`;
  const result = imageSchema.safeParse(await read(imagePath));
  if (
    !result.success ||
    result.data.id !== id ||
    result.data.visibility !== "shared" ||
    ["deleted", "pending_delete"].includes(result.data.status)
  ) {
    return null;
  }
  return {
    read,
    membersPath: `${imagePath}/members`,
    isOwner:
      normalizeMutationProjectId(result.data.owner) ===
      normalizeMutationProjectId(scope.projectId),
  };
}

type SharingTarget = NonNullable<Awaited<ReturnType<typeof readSharingTarget>>>;

async function readMember(
  target: Pick<SharingTarget, "read" | "membersPath">,
  id: string,
  projectId: string,
) {
  const member = memberSchema.safeParse(
    await target.read(`${target.membersPath}/${encodeURIComponent(projectId)}`),
  );
  if (
    !member.success ||
    member.data.image_id !== id ||
    normalizeMutationProjectId(member.data.member_id) !==
      normalizeMutationProjectId(projectId)
  ) {
    return null;
  }
  return { projectId: member.data.member_id, status: member.data.status };
}

export async function listGlanceIncomingSharesPage(
  scope: GlanceImageReadScope,
  pageMarker: string | null,
): Promise<GlanceIncomingSharesPage> {
  const marker = glanceImageId.nullable().parse(pageMarker);
  const read = await glanceImageRead(scope);
  const projectId = glanceMemberProjectId.parse(scope.projectId);
  const projectKey = normalizeMutationProjectId(projectId);
  const query = new URLSearchParams({
    visibility: "shared",
    member_status: "all",
    limit: String(incomingPageSize),
    sort: "created_at:desc,id:desc",
  });
  if (marker) query.set("marker", marker);
  const page = incomingPageSchema.parse(await read(`/v2/images?${query}`));
  const nextMarker = page.next
    ? glanceNextImageMarker(page.next, page.images.at(-1)?.id)
    : null;
  if (nextMarker && nextMarker === marker) {
    throw new OpenStackPayloadError("Repeated Glance image pagination marker.");
  }

  // Glance does not apply the member-status filter to its admin catalog.
  const candidates = new Map<string, { id: string; name: string | null; ownerProjectId: string }>();
  for (const { id, owner, name, visibility, status } of page.images) {
    if (
      id !== marker &&
      owner &&
      normalizeMutationProjectId(owner) !== projectKey &&
      visibility === "shared" &&
      status !== "deleted" &&
      status !== "pending_delete"
    ) {
      candidates.set(id, { id, name: name ?? null, ownerProjectId: owner });
    }
  }
  const shares: GlanceIncomingShare[] = [];
  const images = [...candidates.values()];
  for (let i = 0; i < images.length; i += membershipConcurrency) {
    const batch = await Promise.all(
      images.slice(i, i + membershipConcurrency).map(async (image) => {
        try {
          const member = await readMember(
            { read, membersPath: `/v2/images/${image.id}/members` },
            image.id,
            projectId,
          );
          if (!member) {
            throw new OpenStackPayloadError("Invalid Glance image membership response");
          }
          return { ...image, status: member.status };
        } catch (error) {
          if (error instanceof OpenStackRequestError && error.status === 404) return null;
          throw error;
        }
      }),
    );
    for (const share of batch) {
      if (share) shares.push(share);
    }
  }
  return { shares, nextMarker };
}

export async function getGlanceImageSharing(
  scope: GlanceImageReadScope,
  imageId: string,
): Promise<GlanceImageSharing | null> {
  const id = glanceImageId.parse(imageId);
  try {
    const target = await readSharingTarget(scope, id);
    if (!target) return null;
    if (!target.isOwner) {
      const member = await readMember(target, id, scope.projectId);
      return member ? { kind: "recipient", member } : null;
    }

    const collection = membersSchema.safeParse(await target.read(target.membersPath));
    if (!collection.success) {
      throw new OpenStackPayloadError("Invalid Glance image members response");
    }
    const members = new Map<string, GlanceImageMember>();
    for (const member of collection.data.members) {
      if (member.image_id === id) {
        members.set(normalizeMutationProjectId(member.member_id), {
          projectId: member.member_id,
          status: member.status,
        });
      }
    }
    return { kind: "owner", members: [...members.values()] };
  } catch (error) {
    if (error instanceof OpenStackRequestError && error.status === 404) return null;
    throw error;
  }
}

export async function changeGlanceImageSharing(
  expectedScope: GlanceImageReadScope,
  imageId: string,
  input: GlanceImageSharingChange,
): Promise<MutationResult<null>> {
  const guarded = await guardMutationContext(expectedScope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId;
  const id = glanceImageId.safeParse(imageId);
  const change = changeSchema.safeParse(input);
  const project = glanceMemberProjectId.safeParse(active.projectId);
  if (!id.success || !change.success || !project.success || !regionId) {
    return mutationFailure(
      { code: "validation-failed", message: "Invalid image or project selection.", retryable: false },
      active,
    );
  }

  const scope = { projectId: project.data, regionId };
  const action = change.data;
  const forbidden = () =>
    mutationFailure(mutationErrorForStatus(403, "change this image membership"), scope);
  const response = action.kind === "respond";
  const granting = action.kind === "grant";
  const projectId = response ? scope.projectId : action.projectId;
  if (
    !response &&
    normalizeMutationProjectId(projectId) === normalizeMutationProjectId(scope.projectId)
  ) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Choose a project other than the image owner.",
        retryable: false,
      },
      scope,
    );
  }

  try {
    const target = await readSharingTarget(scope, id.data);
    if (!target || (response ? target.isOwner : !target.isOwner)) {
      return forbidden();
    }
    const member = granting ? null : await readMember(target, id.data, projectId);
    if (!granting && !member) return forbidden();
    if (response && member?.status === action.status) {
      return mutationFailure(
        {
          code: "validation-failed",
          message: "This is already the project's membership status.",
          retryable: false,
        },
        scope,
      );
    }

    return executeOpenStackMutation({
      ...service,
      scope,
      path: granting
        ? target.membersPath
        : `${target.membersPath}/${encodeURIComponent(projectId)}`,
      method: granting ? "POST" : response ? "PUT" : "DELETE",
      body: granting ? { member: projectId } : response ? { status: action.status } : undefined,
      actionLabel: granting ? "share this image" : response ? "set image membership status" : "revoke this image share",
      successMessage: granting ? "Image shared." : response ? "Image membership updated." : "Image sharing revoked.",
      invalidates: ["/compute/images", `/compute/images/${id.data}`],
      transform: () => null,
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(mutationErrorForStatus(error.status, "read this image membership"), scope);
    }
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Could not verify image sharing with Glance.",
        retryable: true,
      },
      scope,
    );
  }
}
