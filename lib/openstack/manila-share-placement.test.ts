import { describe, expect, it } from "vitest";

import { resolveManilaSharePlacement } from "@/lib/openstack/manila-share-placement";
import type { ManilaShareNetwork, ManilaShareType } from "@/types/openstack";

const managed: ManilaShareType = {
  id: "managed",
  name: "Managed share servers",
  is_default: true,
  required_extra_specs: { driver_handles_share_servers: "True" },
};
const unmanaged: ManilaShareType = {
  id: "unmanaged",
  name: "Operator-managed networking",
  extra_specs: { driver_handles_share_servers: "False" },
};
const network: ManilaShareNetwork = { id: "network", name: "Tenant network" };

describe("Manila share placement", () => {
  it.each([undefined, managed.id])(
    "requires a network when the explicit or default type manages share servers (%s)",
    (typeId) => {
      expect(
        resolveManilaSharePlacement([unmanaged, managed], typeId, undefined),
      ).toMatchObject({
        shareType: managed,
        networkMode: "required",
        issue: "Select a share network for this share type.",
      });
      expect(
        resolveManilaSharePlacement([unmanaged, managed], typeId, network),
      ).toMatchObject({ shareType: managed, network, issue: undefined });
    },
  );

  it.each([undefined, network])(
    "does not require or submit a network for operator-managed networking (%s)",
    (selection) => {
      expect(
        resolveManilaSharePlacement([managed, unmanaged], unmanaged.id, selection),
      ).toMatchObject({
        networkMode: "not-used",
        network: undefined,
        issue: undefined,
      });
    },
  );

  it("does not mistake the only visible share type for the default", () => {
    expect(
      resolveManilaSharePlacement([unmanaged], undefined, undefined),
    ).toMatchObject({
      networkMode: "unknown",
      issue: "No default share type is visible. Select a share type.",
    });
  });

  it("does not treat a missing network capability as false", () => {
    const type = { id: "unknown", name: "Unverified" };
    expect(resolveManilaSharePlacement([type], type.id, network)).toMatchObject({
      networkMode: "unknown",
      issue: "Could not verify the share network requirement for this share type.",
    });
  });
});
