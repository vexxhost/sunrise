import { normalizeMutationProjectId } from "@/lib/mutations";
import type { KeystoneRole } from "@/types/openstack";

export function hasNeutronAdministratorRole(
  roles: KeystoneRole[] | undefined,
): boolean {
  return Boolean(
    roles?.some((role) => role.name.trim().toLowerCase() === "admin"),
  );
}

export function hasNeutronNetworkSharingRole(roles: KeystoneRole[] | undefined) {
  return hasNeutronAdministratorRole(roles) || Boolean(
    roles?.some(({ name }) => name.trim().toLowerCase() === "member"),
  );
}

export function hasNeutronQosManagementRole(roles: KeystoneRole[] | undefined) {
  return hasNeutronAdministratorRole(roles) || Boolean(
    roles?.some(({ name }) => name.trim().toLowerCase() === "manager"),
  );
}

export function neutronResourceOwnedByProject(
  resource: { project_id?: string | null; tenant_id?: string | null },
  projectId: string,
) {
  const project = normalizeMutationProjectId(projectId);
  const owners = [resource.project_id, resource.tenant_id].filter((id) => id != null);
  return Boolean(project) && owners.length > 0 &&
    owners.every((id) => normalizeMutationProjectId(id) === project);
}
