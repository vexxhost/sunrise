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
  selection: string[],
  clear: boolean,
) {
  const next = clear ? [] : selection;
  const before = new Set(original.map(portSecurityGroupKey));
  const after = new Set(next.map(portSecurityGroupKey));
  return before.size === after.size && [...after].every((id) => before.has(id))
    ? undefined
    : next;
}
