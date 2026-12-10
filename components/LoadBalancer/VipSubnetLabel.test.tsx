import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { VipSubnetLabel } from "./VipSubnetLabel";

const { ownerId, otherOwnerId } = vi.hoisted(() => ({
  ownerId: "4bcfde83cc294d22baddfc6233a06791",
  otherOwnerId: "ed5f54d62347474fb3ec3313cca6e170",
}));

vi.mock("@/components/cloud/CloudContext", () => ({
  useCloudContext: () => ({
    projects: [
      { id: ownerId, name: "Primary project" },
      { id: otherOwnerId, name: "Shared owner" },
    ],
  }),
}));

const subnet = {
  id: "2a3ee508-fadf-4203-9f4d-f8f861cc1144",
  name: "vip-subnet",
  cidr: "192.0.2.0/24",
  network_id: "e10a4489-9af7-45f2-882f-a47f7ffc8c2c",
  project_id: ownerId,
};

describe("VIP subnet picker identity", () => {
  it("distinguishes identical subnet, network and CIDR labels by subnet ID and owner", () => {
    const sameProject = { ...subnet, id: "52ecd461-4713-40ae-aab3-b7238453c065" };
    const shared = { ...subnet, id: "2217ca4f-3722-40ae-88cc-20fb92f21395", project_id: otherOwnerId };
    const html = [subnet, sameProject, shared].map((choice) =>
      renderToStaticMarkup(<VipSubnetLabel subnet={choice} networkName="private" />),
    );
    expect(html[0]).toContain("Owner: Primary project");
    expect(html[1]).toContain('aria-hidden="true">52ecd461');
    expect(html[2]).toContain("Owner: Shared owner");
    for (const [index, choice] of [subnet, sameProject, shared].entries()) {
      expect(html[index]).toContain(choice.id);
      expect(html[index]).toContain("Network: private");
      expect(html[index]).toContain(choice.cidr);
    }
  });

  it("keeps the network and owner identities when names are unavailable", () => {
    const projectId = "43cfde83cc294d22baddfc6233a06791";
    const html = renderToStaticMarkup(<VipSubnetLabel subnet={{
      ...subnet, name: "", cidr: "2001:db8:31::/64", project_id: undefined, tenant_id: projectId,
    }} />);
    expect(html).toContain("Unnamed subnet");
    expect(html).toContain(`Owner: ${projectId}`);
    expect(html).toContain(`Network: ${subnet.network_id}`);
    expect(html).toContain("2001:db8:31::/64");
  });
});
