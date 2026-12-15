import type { AccessRoleDetailsResult } from "@/lib/s3/role-actions";

type RoleDetails = Extract<AccessRoleDetailsResult, { ok: true }>;

export type SavedRoleDraft =
  "duration" | "tags" | "trust-policy" | { policyName: string; deleted?: true };

export type RoleRefresh = { draft?: SavedRoleDraft; confirmed: boolean };

export function roleEditorReadback(
  previous: Pick<RoleDetails, "id" | "roleArn">,
  next: RoleDetails,
  { draft, confirmed }: RoleRefresh,
) {
  if (
    next.roleArn !== previous.roleArn ||
    (previous.id && next.id && next.id !== previous.id)
  ) {
    return "replacement";
  }

  if (!draft) return "apply";
  if (draft === "duration")
    return next.maxSessionDuration !== null ? "apply" : "retry";
  if (draft === "tags") return next.tagsListingComplete ? "apply" : "retry";
  if (draft === "trust-policy")
    return next.assumeRolePolicy !== null ? "apply" : "retry";
  if (!next.inlinePoliciesAvailable) return "retry";

  const policy = next.inlinePolicies.find(
    ({ name }) => name === draft.policyName,
  );
  const readable = draft.deleted ? !confirmed || !policy : !!policy?.document;
  return readable ? "apply" : "retry";
}
