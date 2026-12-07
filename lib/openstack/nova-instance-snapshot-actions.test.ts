import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  mutate: vi.fn(),
  computeCapabilities: vi.fn(),
  endpoint: vi.fn(),
  serviceEnabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({
  isServiceEnabled: mocks.serviceEnabled,
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.mutate }));
vi.mock("./capabilities-server", () => ({
  discoverComputeCapabilities: mocks.computeCapabilities,
}));
vi.mock("./catalog", () => ({ getServiceEndpoint: mocks.endpoint }));

import {
  createInstanceSnapshotAction,
  getInstanceSnapshotStatusAction,
} from "./nova-instance-snapshot-actions";
import { OpenStackRequestError } from "./request";
import { instanceSnapshotProgress } from "./nova-instance-snapshot";

const serverId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const originalImage = "0c202a0a-6255-4db4-8608-20bf66f8fe27";
const imageId = "20c140ce-c19d-4c33-84ac-3dac59ec42d0";
const dataVolumeId = "683228b6-9aa3-4f20-bc39-06638b852f0f";
const scope = { projectId: "demo", regionId: "RegionOne" };
const instance = (fields: Record<string, unknown> = {}) => ({
  server: {
    id: serverId,
    tenant_id: scope.projectId,
    status: "ACTIVE",
    image: { id: originalImage },
    "OS-EXT-STS:task_state": null,
    "os-extended-volumes:volumes_attached": [],
    ...fields,
  },
});
const withDataVolume = {
  "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
  "os-extended-volumes:volumes_attached": [{ id: dataVolumeId }],
};
const dataAttachment = { volumeId: dataVolumeId, serverId, device: "vdb" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({
    ok: true,
    context: { scope, projectToken: "scoped-token" },
  });
  mocks.computeCapabilities.mockResolvedValue({
    discoveryStatus: "available",
    microversions: { minimum: "2.1", maximum: "2.99" },
  });
  mocks.endpoint.mockResolvedValue("https://glance.test");
  mocks.serviceEnabled.mockReturnValue(true);
  mocks.request.mockResolvedValue(instance());
  mocks.mutate.mockImplementation(async ({ transform }) => ({
    ok: true,
    data: transform({ image_id: imageId }),
  }));
});

describe("createInstanceSnapshotAction", () => {
  it("returns the Glance ID from Nova's microversioned response", async () => {
    await expect(
      createInstanceSnapshotAction(scope, serverId, " My snapshot "),
    ).resolves.toMatchObject({ ok: true, data: { imageId } });
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope,
        method: "POST",
        path: `/servers/${serverId}/action`,
        apiVersion: "compute 2.45",
        body: { createImage: { name: "My snapshot" } },
      }),
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [{ transform }] = mocks.mutate.mock.calls[0];
    expect(() => transform({ image_id: "invalid" })).toThrow();
    expect(() => transform(null)).toThrow();
  });

  it.each(["2.44", "2.10"])(
    "does not write with a configured API ceiling of %s",
    async (maximum) => {
      mocks.computeCapabilities.mockResolvedValue({
        discoveryStatus: "available",
        microversions: { minimum: "2.1", maximum: "2.99" },
        configuredMicroversionMaximum: maximum,
      });
      await expect(
        createInstanceSnapshotAction(scope, serverId, "Snapshot"),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable" },
      });
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it("does not write if Glance has no regional endpoint", async () => {
    mocks.endpoint.mockResolvedValue(null);
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it.each([
    [{ image: "" }, "conflict"],
    [{ "os-extended-volumes:volumes_attached": [{ id: imageId }] }, "conflict"],
    [{ "os-extended-volumes:volumes_attached": undefined }, "invalid-response"],
    [{ "OS-EXT-STS:task_state": "image_snapshot_pending" }, "conflict"],
    [{ status: "ERROR" }, "conflict"],
    [{ id: imageId }, "permission-denied"],
    [{ tenant_id: "another-project" }, "permission-denied"],
  ])("rejects unsafe or unverified source %j", async (change, code) => {
    mocks.request.mockResolvedValue(instance(change));
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({ ok: false, error: { code } });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("snapshots the image-backed root after Nova confirms a data volume", async () => {
    mocks.request
      .mockResolvedValueOnce(instance(withDataVolume))
      .mockResolvedValueOnce({ volumeAttachments: [dataAttachment] });
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({ ok: true, data: { imageId } });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/servers/${serverId}/os-volume_attachments`,
        apiVersion: "compute 2.45",
        errorMode: "throw",
      }),
    );
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        body: { createImage: { name: "Snapshot" } },
      }),
    );
  });

  it.each([
    ["root device", [{ ...dataAttachment, device: "vda" }]],
    ["unknown device", [{ ...dataAttachment, device: "unknown" }]],
    ["missing device", [{ ...dataAttachment, device: undefined }]],
    ["volume mismatch", [{ ...dataAttachment, volumeId: imageId }]],
    ["instance mismatch", [{ ...dataAttachment, serverId: imageId }]],
    ["truncated list", []],
    ["duplicate row", [dataAttachment, dataAttachment]],
  ])(
    "rejects inconsistent attachment data: %s",
    async (_label, volumeAttachments) => {
      mocks.request
        .mockResolvedValueOnce(instance(withDataVolume))
        .mockResolvedValueOnce({ volumeAttachments });
      await expect(
        createInstanceSnapshotAction(scope, serverId, "Snapshot"),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it("does not write when Nova denies read access to volume attachments", async () => {
    mocks.request
      .mockResolvedValueOnce(instance(withDataVolume))
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("does not query the cloud after a context switch or for a malformed request", async () => {
    const error = { code: "context-changed" };
    mocks.guard.mockResolvedValue({ ok: false, result: { ok: false, error } });
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({ ok: false, error });
    await expect(
      createInstanceSnapshotAction(scope, "bad-id", "Snapshot"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.endpoint).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("does not invite a second write after an unconfirmed POST", async () => {
    mocks.mutate.mockResolvedValue({
      ok: false,
      error: { code: "network-error", retryable: true },
    });
    await expect(
      createInstanceSnapshotAction(scope, serverId, "Snapshot"),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        retryable: false,
        message: expect.stringContaining("Check Images"),
      },
    });
  });
});

describe("getInstanceSnapshotStatusAction", () => {
  it.each([
    ["queued", "pending"],
    ["saving", "pending"],
    ["active", "ready"],
    ["killed", "unavailable"],
    ["deleted", "unavailable"],
  ] as const)("reports Glance %s as %s", async (status, progress) => {
    mocks.request.mockResolvedValue({
      id: imageId,
      owner: scope.projectId,
      status,
    });
    const result = await getInstanceSnapshotStatusAction(scope, imageId);
    expect(result).toMatchObject({ ok: true, data: status });
    expect(instanceSnapshotProgress(status)).toBe(progress);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        serviceType: "image",
        path: `/v2/images/${imageId}`,
      }),
    );
  });

  it("does not report status for the wrong project or image", async () => {
    mocks.request.mockResolvedValueOnce({
      id: imageId,
      owner: "other",
      status: "active",
    });
    mocks.request.mockResolvedValueOnce({
      id: originalImage,
      owner: scope.projectId,
      status: "active",
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        getInstanceSnapshotStatusAction(scope, imageId),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "permission-denied" },
      });
    }
  });

  it("reports a failed status read without claiming snapshot completion", async () => {
    mocks.request.mockRejectedValue(
      new OpenStackRequestError(404, "Not Found"),
    );
    await expect(
      getInstanceSnapshotStatusAction(scope, imageId),
    ).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });
});
