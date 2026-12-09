import { describe, expect, it } from "vitest";
import {
  manageableNeutronRbacAccess,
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
    expect(manageableNeutronRbacAccess(policy, owner, role("member"))).toBe(
      "shared",
    );
    expect(manageableNeutronRbacAccess(policy, owner, role("admin"))).toBe(
      "shared",
    );
    expect(
      manageableNeutronRbacAccess(policy, owner, role("reader")),
    ).toBeNull();
    expect(
      manageableNeutronRbacAccess(gateway, owner, role("member")),
    ).toBeNull();
    expect(manageableNeutronRbacAccess(gateway, owner, role("admin"))).toBe(
      "gateway",
    );
  });

  it("only offers address group sharing to its owner when supported, never gateway access", () => {
    const group = { ...policy, objectType: "address_group" };
    expect(
      manageableNeutronRbacAccess(group, owner, role("member"), ["address_group"]),
    ).toBe("shared");
    expect(
      manageableNeutronRbacAccess(group, target, role("admin"), ["address_group"]),
    ).toBeNull();
    expect(
      manageableNeutronRbacAccess(
        { ...group, action: "access_as_external" },
        owner,
        role("admin"),
        ["address_group"],
      ),
    ).toBeNull();
  });

  it("only offers shared access for targeted security group policies owned by the active project", () => {
    const group = { ...policy, objectType: "security_group" };
    expect(manageableNeutronRbacAccess(group, owner, role("member"), ["security_group"])).toBe("shared");
    expect(manageableNeutronRbacAccess(group, target, role("admin"), ["security_group"])).toBeNull();
    expect(manageableNeutronRbacAccess({ ...group, action: "access_as_external" }, owner, role("admin"), ["security_group"])).toBeNull();
  });

  it("offers QoS grant actions only for supported and owned policies", () => {
    const qos = { ...policy, objectType: "qos_policy" };
    expect(manageableNeutronRbacAccess(qos, owner, role("member"), ["qos_policy"])).toBe("shared");
    expect(manageableNeutronRbacAccess(qos, target, role("admin"), ["qos_policy"])).toBeNull();
    expect(manageableNeutronRbacAccess(qos, owner, role("admin"))).toBeNull();
  });

  it.each([
    { targetProjectId: "*" },
    { targetProjectId: owner },
    { targetProjectId: "invalid" },
    { ownerProjectId: target },
    { ownerProjectId: null },
    { action: "unknown" },
    { objectType: "address_group" },
    { objectType: "security_group" },
  ])(
    "keeps wildcard, self, foreign, or unsupported policies read-only: %o",
    (patch) => {
      expect(
        manageableNeutronRbacAccess(
          { ...policy, ...patch },
          owner,
          role("admin"),
        ),
      ).toBeNull();
    },
  );
});
