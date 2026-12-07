import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  compute: vi.fn(),
  storage: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  discoverBlockStorageCapabilities: mocks.storage,
  discoverComputeCapabilities: mocks.compute,
}));

import { readNovaRebuildTarget } from "./nova-rebuild-target";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const serverId = "48236215-9739-4428-813b-73616fbb9f6b";
const volumeId = "523a4c67-bd01-45d7-bea8-36091ed7ef93";
const imageId = "c1443549-548b-4474-b050-f5a417e797e6";
const attachmentId = "73251af8-aa99-4468-b25b-7ca1c6a9c5e1";
const attachments = [
  { volumeId, serverId, device: "sda", attachment_id: attachmentId },
];
const server = {
  id: serverId,
  tenant_id: scope.projectId,
  name: "rebuild-test",
  status: "SHUTOFF",
  locked: false,
  image: "",
  "OS-EXT-STS:task_state": null,
  "os-extended-volumes:volumes_attached": [{ id: volumeId }],
};
const volume = {
  id: volumeId,
  name: "boot",
  size: 2,
  status: "in-use",
  multiattach: false,
  attachments: [
    {
      server_id: serverId,
      volume_id: volumeId,
      device: "/dev/sda",
      attachment_id: attachmentId,
    },
  ],
};

function prepare(
  serverOverrides = {},
  attachmentOverride = attachments,
  volumeOverrides = {},
) {
  mocks.request.mockResolvedValueOnce({
    server: { ...server, ...serverOverrides },
  });
  mocks.request.mockResolvedValueOnce({
    volumeAttachments: attachmentOverride,
  });
  mocks.request.mockResolvedValueOnce({
    volume: { ...volume, ...volumeOverrides },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.enabled.mockReturnValue(true);
  mocks.compute.mockResolvedValue({
    discoveryStatus: "available",
    microversions: { minimum: "2.1", maximum: "2.100" },
  });
  mocks.storage.mockResolvedValue({
    discoveryStatus: "available",
    microversions: { minimum: "3.0", maximum: "3.71" },
  });
});

describe("checking the instance rebuild target", () => {
  it("verifies a stopped volume-backed target without admin-only attributes", async () => {
    prepare();
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      {
        ok: true,
        data: {
          apiVersion: "compute 2.93",
          instanceName: server.name,
          bootVolume: { id: volumeId, name: "boot", size: 2 },
        },
      },
    );
    expect(mocks.request.mock.calls.map(([request]) => request.path)).toEqual([
      `/servers/${serverId}`,
      `/servers/${serverId}/os-volume_attachments`,
      `/volumes/${volumeId}`,
    ]);
    expect(mocks.request.mock.calls[1][0].apiVersion).toBe("compute 2.93");
  });

  it("keeps image-backed rebuild with data volumes when the root device is hidden", async () => {
    mocks.request.mockResolvedValueOnce({
      server: { ...server, image: { id: imageId }, status: "ACTIVE" },
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toEqual(
      expect.objectContaining({
        ok: true,
        data: { apiVersion: "compute 2.79", instanceName: server.name },
      }),
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.compute).not.toHaveBeenCalled();
    expect(mocks.storage).not.toHaveBeenCalled();
  });

  it("keeps image-backed rebuild when the reported data device is not the root", async () => {
    prepare(
      {
        image: { id: imageId },
        status: "ACTIVE",
        "OS-EXT-SRV-ATTR:root_device_name": "/dev/sda",
      },
      [{ ...attachments[0], device: "sdb" }],
    );
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: true, data: { apiVersion: "compute 2.79" } },
    );
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.compute).not.toHaveBeenCalled();
    expect(mocks.storage).not.toHaveBeenCalled();
  });

  it.each([
    { status: "ACTIVE" },
    { locked: true },
    { "OS-EXT-STS:task_state": "powering-on" },
    { "os-extended-volumes:volumes_attached": [] },
    {
      "os-extended-volumes:volumes_attached": [
        { id: volumeId },
        { id: imageId },
      ],
    },
  ])(
    "rejects unsafe instance state before reading attachments: %j",
    async (fields) => {
      prepare(fields);
      await expect(
        readNovaRebuildTarget(scope, serverId),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.request).toHaveBeenCalledTimes(1);
    },
  );

  it("does not fall back to a legacy rebuild when Nova reports an image and a root volume", async () => {
    prepare({
      image: { id: imageId },
      "OS-EXT-SRV-ATTR:root_device_name": "/dev/sda",
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "conflict" } },
    );
  });

  it("does not reimage when Nova exposes a root device that is not the attached volume", async () => {
    prepare({ "OS-EXT-SRV-ATTR:root_device_name": "/dev/sdb" });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "conflict" } },
    );
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it.each(
    [
      [],
      [{ ...attachments[0], device: null }],
      [{ ...attachments[0], volumeId: imageId }],
      [...attachments, { ...attachments[0], volumeId: imageId, device: "sdb" }],
    ].map((attachmentList) => ({ attachmentList })),
  )(
    "rejects an incomplete or contradictory Nova attachment list: $attachmentList",
    async ({ attachmentList }) => {
      mocks.request
        .mockResolvedValueOnce({ server })
        .mockResolvedValueOnce({ volumeAttachments: attachmentList });
      await expect(
        readNovaRebuildTarget(scope, serverId),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.request).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { multiattach: true },
    { status: "detaching" },
    { "os-vol-tenant-attr:tenant_id": "different-project" },
    { attachments: [{ ...volume.attachments[0], server_id: imageId }] },
    { attachments: [{ ...volume.attachments[0], device: "/dev/sdb" }] },
    { attachments: [{ ...volume.attachments[0], attachment_id: imageId }] },
  ])(
    "fails closed when Cinder cannot prove exclusive boot volume access: %j",
    async (fields) => {
      prepare({}, attachments, fields);
      await expect(
        readNovaRebuildTarget(scope, serverId),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    },
  );

  it("rejects a legacy boot attachment without a Nova attachment ID", async () => {
    mocks.request.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      volumeAttachments: [
        { volumeId, serverId, device: "sda", attachment_id: null },
      ],
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "conflict" } },
    );
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("enforces the Nova microversion ceiling even when the cloud advertises newer versions", async () => {
    prepare();
    mocks.compute.mockResolvedValue({
      discoveryStatus: "available",
      microversions: { minimum: "2.1", maximum: "2.100" },
      configuredMicroversionMaximum: "2.92",
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      {
        ok: false,
        error: {
          code: "service-unavailable",
          retryable: false,
          message: expect.stringContaining("2.92"),
        },
      },
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("refuses to rebuild unless Cinder advertises reimage support", async () => {
    prepare();
    mocks.storage.mockResolvedValue({
      discoveryStatus: "available",
      microversions: { minimum: "3.0", maximum: "3.67" },
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      {
        ok: false,
        error: {
          code: "service-unavailable",
          message: expect.stringContaining("3.68"),
        },
      },
    );
  });

  it("fails closed for missing discovery and project-mismatched or inaccessible instances", async () => {
    mocks.request.mockResolvedValueOnce({
      server: { ...server, tenant_id: "different-project" },
    });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "permission-denied" } },
    );
    mocks.request.mockRejectedValueOnce(
      new OpenStackRequestError(404, "Missing"),
    );
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "not-found" } },
    );
    prepare();
    mocks.compute.mockResolvedValue({ discoveryStatus: "unavailable" });
    await expect(readNovaRebuildTarget(scope, serverId)).resolves.toMatchObject(
      { ok: false, error: { code: "service-unavailable", retryable: true } },
    );
  });
});
