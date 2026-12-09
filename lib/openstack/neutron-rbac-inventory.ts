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
