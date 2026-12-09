import { normalizeMutationProjectId } from "@/lib/mutations";

export function resourcePickerOwnerLabel(
  ownerId: string | null | undefined,
  projects: readonly { id: string; name: string }[],
) {
  const owner = ownerId?.trim();
  if (!owner) return "Owner unavailable";

  const key = normalizeMutationProjectId(owner);
  const name = key
    ? projects.find(({ id }) => normalizeMutationProjectId(id) === key)?.name
    : undefined;
  return `Owner: ${name?.trim() || owner}`;
}
