export function portSecurityAttachmentDraft<T>(
  draft: T[],
  { wasEnabled, enabled }: { wasEnabled: boolean; enabled: boolean },
): T[] | undefined {
  if (enabled) return draft;
  return wasEnabled ? [] : undefined;
}

export function portSecurityGroupKey(id: string) {
  return id.toLowerCase();
}

export function unresolvedPortSecurityGroupIds(
  catalog: readonly { id: string }[],
  selection: readonly string[],
) {
  const seen = new Set(catalog.map(({ id }) => portSecurityGroupKey(id)));
  return selection.filter((id) => {
    const key = portSecurityGroupKey(id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function portSecurityGroupSelectionIssue(
  selection: readonly string[] | undefined,
  catalog: readonly { id: string }[],
  { loading, failed }: { loading: boolean; failed: boolean },
) {
  if (!selection?.length) return undefined;
  if (failed) return "lookup-failed";
  if (loading) return "lookup-pending";
  if (unresolvedPortSecurityGroupIds(catalog, selection).length) {
    return "not-in-catalog";
  }
}

export function togglePortSecurityGroupId(
  selection: string[],
  id: string,
  checked: boolean,
) {
  const key = portSecurityGroupKey(id);
  if (!checked)
    return selection.filter((value) => portSecurityGroupKey(value) !== key);
  return selection.some((value) => portSecurityGroupKey(value) === key)
    ? selection
    : [...selection, id];
}

export function portSecurityGroupIdsPatch(
  original: readonly string[],
  selection: string[] | undefined,
) {
  if (selection === undefined) return undefined;
  const before = new Set(original.map(portSecurityGroupKey));
  const after = new Set(selection.map(portSecurityGroupKey));
  return before.size === after.size && [...after].every((id) => before.has(id))
    ? undefined
    : selection;
}
