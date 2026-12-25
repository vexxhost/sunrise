import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  discover: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: () => true }));
vi.mock("./capabilities-server", () => ({
  discoverComputeCapabilities: mocks.discover,
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import { getNovaBootImageProperties } from "./nova-boot-image-properties-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const serverId = "00000000-0000-4000-8000-00000000001a";
const imageId = "00000000-0000-4000-8000-00000000001b";
const otherId = "00000000-0000-4000-8000-00000000001c";
const capabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "2.1", maximum: "2.100" },
};
const server = {
  id: serverId,
  tenant_id: scope.projectId,
  image: { id: imageId, properties: { os_distro: "ubuntu" } },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.discover.mockResolvedValue(capabilities);
});

describe("Nova boot image properties", () => {
  it("negotiates the single server read and sends only bounded, known properties to the browser", async () => {
    mocks.request.mockResolvedValue({
      server: {
        ...server,
        image: {
          id: imageId,
          properties: {
            architecture: " x86_64 ",
            os_version: { malformed: true },
            hw_firmware_type: "uefi",
            hw_machine_type: "a".repeat(256),
            hw_qemu_guest_agent: "yes",
          },
        },
        user_data: "not relevant",
      },
    });
    await expect(
      getNovaBootImageProperties(scope, { serverId, imageId }),
    ).resolves.toEqual({ architecture: "x86_64", hw_firmware_type: "uefi" });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "compute",
      serviceName: "nova",
      path: `/servers/${serverId}`,
      apiVersion: "compute 2.98",
    });
  });

  it.each([
    { ...capabilities, microversions: { minimum: "2.1", maximum: "2.97" } },
    { ...capabilities, configuredMicroversionMaximum: "2.79" },
    { discoveryStatus: "unavailable" },
  ])("skips the detail read when 2.98 isn't confirmed (%j)", async (limits) => {
    mocks.discover.mockResolvedValue(limits);
    await expect(
      getNovaBootImageProperties(scope, { serverId, imageId }),
    ).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    { ...server, id: otherId },
    { ...server, tenant_id: "other-project" },
    { ...server, image: { ...server.image, id: otherId } },
    { ...server, image: "" },
  ])("ignores a mismatched or volume-backed response (%j)", async (result) => {
    mocks.request.mockResolvedValue({ server: result });
    await expect(
      getNovaBootImageProperties(scope, { serverId, imageId }),
    ).resolves.toBeNull();
  });

  it("does not contact Nova after scope changes", async () => {
    mocks.guard.mockResolvedValue({ ok: false });
    await expect(
      getNovaBootImageProperties(scope, { serverId, imageId }),
    ).resolves.toBeNull();
    expect(mocks.discover).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
