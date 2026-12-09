import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NetworkPickerLabel } from "./NetworkPickerLabel";

const { ownerId, otherOwnerId } = vi.hoisted(() => ({
  ownerId: "4bcfde83cc294d22baddfc6233a06791",
  otherOwnerId: "ed5f54d62347474fb3ec3313cca6e170",
}));

vi.mock("@/components/cloud/CloudContext", () => ({
  useCloudContext: () => ({
    projects: [
      { id: ownerId, name: "Owner project" },
      { id: otherOwnerId, name: "Another project" },
    ],
  }),
}));

const network = {
  id: "2a3ee508-fadf-4203-9f4d-f8f861cc1144",
  name: "shared-network",
  project_id: "4BCFDE83-CC29-4D22-BADD-FC6233A06791",
  tenant_id: ownerId,
};

describe("network picker identity", () => {
  it("shows distinct owner labels across projects and distinct IDs within the same project", () => {
    const sameNameOtherProject = {
      ...network,
      id: "3a53e508-fadf-4203-9f4d-f8f861cc1144",
      project_id: otherOwnerId,
      tenant_id: otherOwnerId,
    };
    const sameNameSameProject = {
      ...network,
      id: "8414e508-fadf-4203-9f4d-f8f861cc1144",
    };
    const options = [network, sameNameOtherProject, sameNameSameProject].map(
      (option) => renderToStaticMarkup(<NetworkPickerLabel network={option} />),
    );
    expect(options[0]).toContain("Owner: Owner project");
    expect(options[1]).toContain("Owner: Another project");
    expect(options[2]).toContain("Owner: Owner project");
    expect(options[0]).toContain('aria-hidden="true">2a3ee508');
    expect(options[2]).toContain('aria-hidden="true">8414e508');
  });

  it("shows the legacy tenant ID when the project name is unknown and the full network ID on review", () => {
    const unknown = "43cfde83cc294d22baddfc6233a06791";
    const html = renderToStaticMarkup(
      <NetworkPickerLabel
        fullId
        network={{ ...network, project_id: undefined, tenant_id: unknown }}
      />,
    );
    expect(html).toContain(`Owner: ${unknown}`);
    expect(html).toContain(`>${network.id}</span>`);
    expect(html).not.toContain('aria-hidden="true"');
  });

  it("does not assign an owner when the Neutron fields conflict", () => {
    const html = renderToStaticMarkup(
      <NetworkPickerLabel network={{ ...network, tenant_id: otherOwnerId }} />,
    );
    expect(html).toContain("Owner unavailable");
    expect(html).not.toContain("Owner: Owner project");
    expect(html).not.toContain("Owner: Another project");
  });
});
