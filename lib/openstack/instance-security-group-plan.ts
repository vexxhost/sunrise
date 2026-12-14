import type { Port, SecurityGroup } from "@/types/openstack";

export function planInstanceSecurityGroupChanges(
  groups: readonly SecurityGroup[],
  ports: readonly Pick<Port, "security_groups">[],
  overrides: Readonly<Record<string, boolean>>,
) {
  const nameCounts = new Map<string, number>();
  const portCounts = new Map<string, number>();
  for (const { name } of groups) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  for (const port of ports) {
    for (const id of new Set(port.security_groups)) {
      portCounts.set(id, (portCounts.get(id) ?? 0) + 1);
    }
  }

  const changes: { group: SecurityGroup; apply: boolean }[] = [];
  const unavailableIds = new Set(Object.keys(overrides));
  const rows = groups.map((group) => {
    const count = portCounts.get(group.id) ?? 0;
    const applied = count > 0 && count === ports.length;
    const mixed = count > 0 && !applied;
    const duplicateName = (nameCounts.get(group.name) ?? 0) > 1;
    const editable = ports.length > 0 && !mixed && !duplicateName;
    const apply = Object.hasOwn(overrides, group.id)
      ? overrides[group.id]
      : undefined;
    const changed = editable && apply !== undefined && apply !== applied;
    if (editable) unavailableIds.delete(group.id);
    if (changed) changes.push({ group, apply });
    return {
      group,
      count,
      applied,
      mixed,
      duplicateName,
      checked: changed ? apply : mixed ? ("indeterminate" as const) : applied,
      changed,
    };
  });
  return { rows, changes, unavailableIds };
}
