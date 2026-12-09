export const NEUTRON_RBAC_INVENTORY_QUERY = "neutron-rbac-inventory";

export type NeutronRbacDirection =
  "Outgoing" | "Incoming" | "All-project grant";

export type NeutronRbacPolicy = {
  id: string;
  objectId: string;
  objectType: string;
  action: string;
  ownerProjectId: string | null;
  targetProjectId: string;
  direction: NeutronRbacDirection;
  resource: { name: string | null } | null;
};

export type NeutronRbacInventory =
  | { ok: true; policies: NeutronRbacPolicy[] }
  | { ok: false; message: string; retryable: boolean };
import { normalizeMutationProjectId } from "@/lib/mutations";
import type { KeystoneRole } from "@/types/openstack";
import { hasNeutronAdministratorRole } from "./neutron-access";
import {
  networkProjectPolicyActions,
  networkShareProjectId,
} from "./neutron-network-sharing";

export function manageableNetworkRbacAccess(
  policy: NeutronRbacPolicy,
  projectId: string,
  roles: KeystoneRole[],
) {
  const owner = normalizeMutationProjectId(projectId);
  if (
    !owner ||
    policy.objectType !== "network" ||
    normalizeMutationProjectId(policy.ownerProjectId) !== owner ||
    !networkShareProjectId.safeParse(policy.targetProjectId).success ||
    normalizeMutationProjectId(policy.targetProjectId) === owner
  )
    return null;

  const admin = hasNeutronAdministratorRole(roles);
  if (policy.action === networkProjectPolicyActions.gateway)
    return admin ? "gateway" : null;
  const member = roles.some(
    ({ name }) => name.trim().toLowerCase() === "member",
  );
  return policy.action === networkProjectPolicyActions.shared &&
    (admin || member)
    ? "shared"
    : null;
}
