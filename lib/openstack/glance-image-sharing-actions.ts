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
  type GlanceImageReadScope,
} from "./glance-image-read";
import {
  glanceMemberProjectId,
  type GlanceImageMember,
  type GlanceImageSharing,
  type GlanceImageSharingChange,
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

async function readMember(target: SharingTarget, id: string, projectId: string) {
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
