import { describe, expect, it } from "vitest";
import {
  manageableNetworkRbacAccess,
  type NeutronRbacPolicy,
} from "./neutron-rbac-inventory";

const owner = "11111111222243338444555555555555";
const target = "22222222333344448555666666666666";
const policy: NeutronRbacPolicy = {
  id: "7211955b-f785-4c57-bb6b-047ecdbf84ba",
  objectId: "f11b5531-e861-4df5-b8e9-a188b9a49953",
  objectType: "network",
  action: "access_as_shared",
  ownerProjectId: owner,
  targetProjectId: target,
  direction: "Outgoing",
  resource: null,
};
const role = (name: string) => [{ id: `${name}-role`, name }];

describe("RBAC inventory write affordances", () => {
  it("offers normal sharing to an owner member or admin and gateway access to admin only", () => {
    const gateway = { ...policy, action: "access_as_external" };
    expect(manageableNetworkRbacAccess(policy, owner, role("member"))).toBe(
      "shared",
    );
    expect(manageableNetworkRbacAccess(policy, owner, role("admin"))).toBe(
      "shared",
    );
    expect(
      manageableNetworkRbacAccess(policy, owner, role("reader")),
    ).toBeNull();
    expect(
      manageableNetworkRbacAccess(gateway, owner, role("member")),
    ).toBeNull();
    expect(manageableNetworkRbacAccess(gateway, owner, role("admin"))).toBe(
      "gateway",
    );
  });

  it.each([
    { targetProjectId: "*" },
    { targetProjectId: owner },
    { targetProjectId: "invalid" },
    { ownerProjectId: target },
    { ownerProjectId: null },
    { action: "unknown" },
    { objectType: "address_group" },
  ])(
    "keeps wildcard, self, foreign, or unsupported policies read-only: %o",
    (patch) => {
      expect(
        manageableNetworkRbacAccess(
          { ...policy, ...patch },
          owner,
          role("admin"),
        ),
      ).toBeNull();
    },
  );
});
