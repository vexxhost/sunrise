import { normalizeMutationProjectId } from "@/lib/mutations";
import type { KeystoneRole } from "@/types/openstack";
import {
  hasNeutronAdministratorRole,
  hasNeutronNetworkSharingRole,
} from "./neutron-access";
import {
  networkProjectPolicyActions,
  networkShareProjectId,
} from "./neutron-network-sharing";

export const NEUTRON_RBAC_INVENTORY_QUERY = "neutron-rbac-inventory";

export const neutronGrantResourceLabels = {
  network: "Network",
  address_group: "Address group",
  security_group: "Security group",
} as const;

export type NeutronGrantResource = keyof typeof neutronGrantResourceLabels;

export function isNeutronGrantResource(value: string): value is NeutronGrantResource {
  return Object.hasOwn(neutronGrantResourceLabels, value);
}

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

export function manageableNeutronRbacAccess(
  policy: NeutronRbacPolicy,
  projectId: string,
  roles: KeystoneRole[],
  addressGroupSharingSupported = false,
  securityGroupSharingSupported = false,
) {
  const owner = normalizeMutationProjectId(projectId);
  if (
    !owner ||
    (policy.objectType !== "network" &&
      !(
        (policy.objectType === "address_group" && addressGroupSharingSupported) ||
        (policy.objectType === "security_group" && securityGroupSharingSupported)
      )) ||
    normalizeMutationProjectId(policy.ownerProjectId) !== owner ||
    !networkShareProjectId.safeParse(policy.targetProjectId).success ||
    normalizeMutationProjectId(policy.targetProjectId) === owner
  )
    return null;

  if (policy.action === networkProjectPolicyActions.gateway)
    return policy.objectType === "network" && hasNeutronAdministratorRole(roles)
      ? "gateway"
      : null;
  return policy.action === networkProjectPolicyActions.shared &&
    hasNeutronNetworkSharingRole(roles)
    ? "shared"
    : null;
}
