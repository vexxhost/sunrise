import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  discoverBlockStorageCapabilities: vi.fn(),
  discoverComputeCapabilities: vi.fn(),
  executeOpenStackMutation: vi.fn(),
  getServicePolicy: vi.fn(),
  guardMutationContext: vi.fn(),
  openstackRequest: vi.fn(),
}));

vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/openstack/capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  CINDER_IN_USE_SNAPSHOT_MICROVERSION: "3.66",
  discoverBlockStorageCapabilities: mocks.discoverBlockStorageCapabilities,
  discoverComputeCapabilities: mocks.discoverComputeCapabilities,
  NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION: "2.85",
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guardMutationContext,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import {
  attachVolumeAction,
  createSnapshotAction,
  createVolumeAction,
  deleteVolumeAction,
  detachVolumeAction,
  updateVolumeAttachmentAction,
} from "@/lib/openstack/cinder-actions";
import { OpenStackRequestError } from "@/lib/openstack/request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const reviewed = {
  volumeId: "bedd5bc4-e60c-4ccb-8c92-c6c20a031e00",
  serverId: "bedd5bc4-e60c-4ccb-8c92-c6c20a031e01",
  attachmentId: "bedd5bc4-e60c-4ccb-8c92-c6c20a031e02",
  device: "/dev/vdb",
};
const replacementAttachmentId = "bedd5bc4-e60c-4ccb-8c92-c6c20a031e03";
const policyUpdate = { ...reviewed, previousDeleteOnTermination: false, deleteOnTermination: true };
const serverPath = `/servers/${reviewed.serverId}`;
const attachmentPath = `${serverPath}/os-volume_attachments/${reviewed.volumeId}`;
const volumePath = `/volumes/${reviewed.volumeId}`;
const cinderAttachment = {
  attachment_id: reviewed.attachmentId,
  server_id: reviewed.serverId,
  volume_id: reviewed.volumeId,
  device: reviewed.device,
};
const attachedVolume = {
  id: reviewed.volumeId,
  status: "in-use",
  "os-vol-tenant-attr:tenant_id": scope.projectId,
  attachments: [cinderAttachment],
};
const attachedServer = {
  id: reviewed.serverId,
  tenant_id: scope.projectId,
  status: "ACTIVE",
  locked: false,
  "OS-EXT-STS:task_state": null,
  "OS-EXT-SRV-ATTR:root_device_name": "/dev/vda",
  image: "",
  "os-extended-volumes:volumes_attached": [{ id: reviewed.volumeId }],
};
const novaAttachment = {
  volumeId: reviewed.volumeId,
  serverId: reviewed.serverId,
  attachment_id: reviewed.attachmentId,
  device: reviewed.device,
  delete_on_termination: false,
};

function attachmentReads(
  overrides: { volume?: unknown; server?: unknown; attachment?: unknown } = {},
) {
  mocks.openstackRequest.mockImplementation(async ({ path, apiVersion }) => {
    if (path === volumePath) return { volume: overrides.volume ?? attachedVolume };
    if (path === serverPath) return { server: overrides.server ?? attachedServer };
    if (path === attachmentPath) return { volumeAttachment: overrides.attachment ??
      (apiVersion === "compute 2.85" ? { ...novaAttachment, attachment_id: undefined } : novaAttachment) };
    throw new Error(`Unexpected fixture read: ${path}`);
  });
}

const newAttach = {
  volumeId: reviewed.volumeId,
  serverId: reviewed.serverId,
  deleteOnTermination: true,
  tag: "data",
};
const availableVolume = { ...attachedVolume, status: "available", attachments: [] };
const availableInstance = { ...attachedServer, "os-extended-volumes:volumes_attached": [] };

function newAttachReads(volume: unknown = availableVolume, server: unknown = availableInstance) {
  attachmentReads({ volume, server });
}

describe("Cinder mutation actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServicePolicy.mockReturnValue({
      disabledServices: [],
      disabledServicesByRegion: {},
    });
    mocks.guardMutationContext.mockResolvedValue({
      ok: true,
      context: {
        projectToken: "project-token",
        scope,
      },
    });
    mocks.openstackRequest.mockResolvedValue({
      volume: { status: "available" },
    });
    mocks.discoverBlockStorageCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "3.0", maximum: "3.71" },
      serviceType: "volume",
    });
    mocks.discoverComputeCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "2.1", maximum: "2.100" },
      serviceType: "compute",
    });
    mocks.executeOpenStackMutation.mockImplementation(async (options) => ({
      ok: true,
      status: "success",
      data: null,
      message: options.successMessage,
      scope,
    }));
  });

  it("narrows volume creation to supported Cinder fields", async () => {
    await createVolumeAction(scope, {
      name: "database",
      description: "Primary data",
      size: "20",
      volumeType: "fast",
      availabilityZone: "nova",
      unexpected: "ignored",
    } as never);

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/volumes",
        apiVersion: "volume 3.0",
        body: {
          volume: {
            name: "database",
            description: "Primary data",
            size: 20,
            availability_zone: "nova",
            volume_type: "fast",
          },
        },
      }),
    );
  });

  it("returns only a validated volume ID for operation tracking", async () => {
    const volumeId = "3735a710-d548-4138-8bda-8a0a6037f67d";
    await createVolumeAction(scope, { name: "database", size: 20 });
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(
      transform({ volume: { id: volumeId.toUpperCase(), host: "internal" } }),
    ).toEqual({ volumeId });
    expect(transform({ volume: { id: "invalid" } })).toEqual({
      volumeId: undefined,
    });
  });

  describe("creating a volume from a Cinder snapshot", () => {
    const snapshotId = "3735a710-d548-4138-8bda-8a0a6037f67d";
    const snapshot = {
      id: snapshotId,
      status: "available",
      size: 12,
      "os-extended-snapshot-attributes:project_id": scope.projectId,
    };
    const input = { name: "database copy", snapshotId, size: 12 };

    it("verifies the scoped source and sends its ID with the requested size", async () => {
      mocks.openstackRequest.mockResolvedValueOnce({ snapshot });

      await expect(
        createVolumeAction(scope, {
          ...input,
          snapshotId: snapshotId.toUpperCase(),
          size: 15,
          metadata: [{ key: "team", value: "storage" }],
        }),
      ).resolves.toMatchObject({ ok: true });

      expect(mocks.guardMutationContext).toHaveBeenCalledExactlyOnceWith(scope);
      expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith({
        path: `/snapshots/${snapshotId}`,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: "volume 3.0",
        regionId: scope.regionId,
        errorMode: "throw",
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          path: "/volumes",
          method: "POST",
          scope,
          body: {
            volume: {
              name: input.name,
              size: 15,
              snapshot_id: snapshotId,
              metadata: { team: "storage" },
            },
          },
        }),
      );
    });

    it.each([
      [{ status: "deleting" }, "conflict"],
      [{ size: 13 }, "validation-failed"],
      [{ id: "fad6716f-302b-45d2-8d35-f5c693020745" }, "not-found"],
      [
        { "os-extended-snapshot-attributes:project_id": "project-b" },
        "not-found",
      ],
      [{ "os-extended-snapshot-attributes:project_id": undefined }, "not-found"],
      [{ size: "12" }, "invalid-response"],
    ])(
      "stops before creating on an invalid source: %j",
      async (patch, code) => {
        mocks.openstackRequest.mockResolvedValueOnce({
          snapshot: { ...snapshot, ...patch },
        });
        await expect(createVolumeAction(scope, input)).resolves.toMatchObject({
          ok: false,
          error: { code },
        });
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it.each([
      { snapshotId: "../other" },
      { availabilityZone: "RegionOther" },
      { volumeType: "other-type" },
    ])(
      "rejects malformed or overridden snapshot inputs before contacting Cinder: %j",
      async (patch) => {
        await expect(
          createVolumeAction(scope, { ...input, ...patch }),
        ).resolves.toMatchObject({
          ok: false,
          error: { code: "validation-failed" },
        });
        expect(mocks.openstackRequest).not.toHaveBeenCalled();
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it("stops a denied source read and does not fall back to a blank volume", async () => {
      mocks.openstackRequest.mockRejectedValueOnce(
        new OpenStackRequestError(403, "Forbidden"),
      );
      await expect(createVolumeAction(scope, input)).resolves.toMatchObject({
        ok: false,
        error: { code: "permission-denied" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it("does not read or write after scope change or service disablement", async () => {
      mocks.guardMutationContext.mockResolvedValueOnce({
        ok: false,
        result: { ok: false, error: { code: "context-changed" }, scope },
      });
      await expect(createVolumeAction(scope, input)).resolves.toMatchObject({
        ok: false,
        error: { code: "context-changed" },
      });
      mocks.getServicePolicy.mockReturnValueOnce({
        disabledServices: ["volume"],
        disabledServicesByRegion: {},
      });
      await expect(createVolumeAction(scope, input)).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable" },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });
  });

  describe("cloning a Cinder volume", () => {
    const sourceVolumeId = "3735a710-d548-4138-8bda-8a0a6037f67d";
    const input = { name: "database clone", sourceVolumeId, size: 12 };
    const volume = {
      id: sourceVolumeId,
      size: 10,
      status: "available",
      attachments: [],
      "os-vol-tenant-attr:tenant_id": scope.projectId,
    };

    it("creates a new volume after verifying the exact detached source", async () => {
      mocks.openstackRequest.mockResolvedValueOnce({ volume });

      await expect(createVolumeAction(scope, {
        ...input,
        sourceVolumeId: sourceVolumeId.toUpperCase(),
        metadata: [{ key: "team", value: "storage" }],
      })).resolves.toMatchObject({ ok: true });

      expect(mocks.guardMutationContext).toHaveBeenCalledExactlyOnceWith(scope);
      expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith({
        path: `/volumes/${sourceVolumeId}`,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: "volume 3.0",
        regionId: scope.regionId,
        errorMode: "throw",
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          path: "/volumes",
          method: "POST",
          scope,
          body: {
            volume: {
              name: input.name,
              size: 12,
              source_volid: sourceVolumeId,
              metadata: { team: "storage" },
            },
          },
        }),
      );
    });

    it.each([
      [{ status: "in-use" }, "conflict"],
      [{ status: "extending" }, "conflict"],
      [{ attachments: [{}] }, "conflict"],
      [{ size: 13 }, "validation-failed"],
      [{ id: "fad6716f-302b-45d2-8d35-f5c693020745" }, "not-found"],
      [{ "os-vol-tenant-attr:tenant_id": "project-b" }, "not-found"],
      [{ "os-vol-tenant-attr:tenant_id": undefined }, "not-found"],
      [{ attachments: undefined }, "invalid-response"],
    ])("stops before creating on an invalid source: %j", async (patch, code) => {
      mocks.openstackRequest.mockResolvedValueOnce({ volume: { ...volume, ...patch } });
      await expect(createVolumeAction(scope, input)).resolves.toMatchObject({
        ok: false, error: { code },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it.each([
      { sourceVolumeId: "../other" },
      { snapshotId: sourceVolumeId },
      { volumeType: "other-type" },
      { availabilityZone: "RegionOther" },
    ])("rejects malformed or contradictory inputs without contacting Cinder: %j", async (patch) => {
      await expect(createVolumeAction(scope, { ...input, ...patch })).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });
  });

  it("sends optional metadata with volume creation and preserves exact values", async () => {
    await createVolumeAction(scope, {
      name: "database",
      size: 20,
      metadata: [
        { key: " environment ", value: "  001  " },
        { key: "team/owner", value: "storage" },
        { key: "marker", value: "" },
      ],
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: "/volumes",
        method: "POST",
        body: {
          volume: expect.objectContaining({
            metadata: { environment: "  001  ", "team/owner": "storage", marker: "" },
          }),
        },
      }),
    );
  });

  it("omits metadata when no entries were supplied", async () => {
    await createVolumeAction(scope, { name: "database", size: 20, metadata: [] });
    expect(mocks.executeOpenStackMutation.mock.calls[0][0].body.volume)
      .not.toHaveProperty("metadata");
  });

  it.each([
    [{ key: "environment", value: "production" }, { key: " environment ", value: "dev" }],
    [{ key: " ", value: "orphan" }],
    [{ key: "team=storage", value: "invalid key" }],
    [{ key: "k".repeat(256), value: "oversized key" }],
    [{ key: "key", value: "v".repeat(256) }],
    [{ key: "key", value: 1 }],
    Array.from({ length: 65 }, (_, index) => ({ key: `key${index}`, value: "" })),
  ].map((metadata) => ({ metadata })))("rejects invalid metadata before any mutation", async ({ metadata }) => {
    await expect(createVolumeAction(scope, {
      name: "database",
      size: 20,
      metadata: metadata as never,
    })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("uses modern snapshot semantics without a force flag", async () => {
    mocks.openstackRequest.mockResolvedValue({
      volume: { status: "in-use" },
    });

    await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "before-upgrade",
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "volume 3.66",
        path: "/snapshots",
        body: {
          snapshot: {
            volume_id: "volume-a",
            name: "before-upgrade",
            description: undefined,
          },
        },
      }),
    );
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body.snapshot.force,
    ).toBeUndefined();
  });

  it("uses baseline snapshot semantics for available volumes", async () => {
    await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "detached-volume",
    });

    expect(mocks.openstackRequest).toHaveBeenCalledWith({
      apiVersion: "volume 3.0",
      path: "/volumes/volume-a",
      regionId: "RegionOne",
      serviceName: "cinder",
      serviceType: "volumev3",
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "volume 3.0" }),
    );
  });

  it("uses the legacy force flag for attached volumes on older Cinder APIs", async () => {
    mocks.openstackRequest.mockResolvedValue({
      volume: { status: "in-use" },
    });
    mocks.discoverBlockStorageCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "3.0", maximum: "3.65" },
      serviceType: "volume",
    });

    await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "legacy-cinder",
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "volume 3.0",
        body: {
          snapshot: expect.objectContaining({ force: true }),
        },
      }),
    );
  });

  it("uses the legacy force flag below the configured Cinder ceiling", async () => {
    mocks.openstackRequest.mockResolvedValue({
      volume: { status: "in-use" },
    });
    mocks.discoverBlockStorageCapabilities.mockResolvedValue({
      configuredMicroversionMaximum: "3.65",
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "3.0", maximum: "3.71" },
      serviceType: "volume",
    });

    await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "operator-ceiling",
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "volume 3.0",
        body: {
          snapshot: expect.objectContaining({ force: true }),
        },
      }),
    );
  });

  it("preserves modern snapshot behavior when Cinder discovery is unavailable", async () => {
    mocks.openstackRequest.mockResolvedValue({
      volume: { status: "in-use" },
    });
    mocks.discoverBlockStorageCapabilities.mockResolvedValue({
      discoveryStatus: "unavailable",
      message: "",
      serviceType: "volume",
    });

    await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "unknown-cinder",
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "volume 3.66",
        body: {
          snapshot: expect.objectContaining({ force: undefined }),
        },
      }),
    );
  });

  it("does not create a snapshot when the volume status cannot be verified", async () => {
    mocks.openstackRequest.mockResolvedValue(null);

    const result = await createSnapshotAction(scope, {
      volumeId: "volume-a",
      name: "unknown-volume",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "service-error", retryable: true },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("removes a deleted volume from saved resources", async () => {
    await deleteVolumeAction(scope, "volume-a");

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: "/volumes/volume-a",
        removedResource: { kind: "volume", id: "volume-a" },
      }),
    );
  });

  it("verifies the live volume and instance before attaching through Nova 2.79", async () => {
    newAttachReads();
    await expect(attachVolumeAction(scope, newAttach)).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest.mock.calls.map(([args]) => [args.path, args.apiVersion])).toEqual([
      [volumePath, "volume 3.0"],
      [serverPath, "compute 2.79"],
    ]);
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        apiVersion: "compute 2.79",
        path: `${serverPath}/os-volume_attachments`,
        body: {
          volumeAttachment: {
            volumeId: reviewed.volumeId,
            delete_on_termination: true,
            tag: "data",
          },
        },
      }),
    );
  });

  it.each([
    ["the volume is changing state", { ...availableVolume, status: "attaching" }, availableInstance],
    ["the volume is in use without multiattach", attachedVolume, availableInstance],
    ["Cinder already lists this attachment", { ...attachedVolume, multiattach: true }, availableInstance],
    ["Nova already lists this attachment", availableVolume, attachedServer],
    ["the instance is locked", availableVolume, { ...availableInstance, locked: true }],
    ["the instance is busy", availableVolume, { ...availableInstance, "OS-EXT-STS:task_state": "rebuilding" }],
    ["the device tag is unsupported there", availableVolume, { ...availableInstance, status: "SHELVED_OFFLOADED" }],
  ])("does not submit an attach when %s", async (_reason, volume, server) => {
    newAttachReads(volume, server);
    await expect(attachVolumeAction(scope, newAttach)).resolves.toMatchObject({
      ok: false, error: { code: "conflict", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("permits multiattach to a different instance but not one that is shelved offloaded", async () => {
    const volume = {
      ...attachedVolume, multiattach: true,
      attachments: [{ ...cinderAttachment, server_id: replacementAttachmentId }],
    };
    newAttachReads(volume);
    await expect(attachVolumeAction(scope, newAttach)).resolves.toMatchObject({ ok: true });
    mocks.executeOpenStackMutation.mockClear();

    newAttachReads(volume, { ...availableInstance, status: "SHELVED_OFFLOADED" });
    await expect(attachVolumeAction(scope, { ...newAttach, tag: undefined })).resolves.toMatchObject({
      ok: false, error: { code: "conflict", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not attach a volume or instance belonging to a different project", async () => {
    for (const [volume, server] of [
      [{ ...availableVolume, "os-vol-tenant-attr:tenant_id": "project-b" }, availableInstance],
      [availableVolume, { ...availableInstance, tenant_id: "project-b" }],
    ]) {
      newAttachReads(volume, server);
      await expect(attachVolumeAction(scope, newAttach)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", requestAttempted: false },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not confuse a failed attach preflight with an unconfirmed Nova submission", async () => {
    mocks.openstackRequest.mockRejectedValue(new Error("Service unavailable"));
    await expect(attachVolumeAction(scope, newAttach)).resolves.toMatchObject({
      ok: false, error: { code: "service-error", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("reads the reviewed attachment from both services before detaching through Nova", async () => {
    attachmentReads();
    await expect(detachVolumeAction(scope, reviewed)).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest.mock.calls.map(([args]) => [args.path, args.apiVersion])).toEqual([
      [volumePath, "volume 3.0"],
      [serverPath, "compute 2.89"],
      [attachmentPath, "compute 2.89"],
    ]);
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: attachmentPath,
        apiVersion: "compute 2.79",
      }),
    );
  });

  it("updates delete-on-termination using Nova 2.85", async () => {
    attachmentReads();
    await expect(updateVolumeAttachmentAction(scope, policyUpdate)).resolves.toMatchObject({ ok: true });

    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "PUT",
        apiVersion: "compute 2.85",
        path: attachmentPath,
        body: {
          volumeAttachment: {
            volumeId: reviewed.volumeId,
            delete_on_termination: true,
          },
        },
      }),
    );
  });

  it("negotiates up to Nova's advertised minimum microversion", async () => {
    attachmentReads();
    mocks.discoverComputeCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "2.90", maximum: "2.100" },
      serviceType: "compute",
    });

    await updateVolumeAttachmentAction(scope, policyUpdate);

    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiVersion: "compute 2.90" }),
    );
  });

  it("falls back to the baseline when Nova capability discovery is unavailable", async () => {
    attachmentReads();
    mocks.discoverComputeCapabilities.mockResolvedValue({
      discoveryStatus: "unavailable",
      message: "",
      serviceType: "compute",
    });

    await updateVolumeAttachmentAction(scope, policyUpdate);

    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiVersion: "compute 2.85" }),
    );
  });

  it("rejects attachment policy updates when Nova is too old", async () => {
    attachmentReads();
    mocks.discoverComputeCapabilities.mockResolvedValue({
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "2.1", maximum: "2.84" },
      serviceType: "compute",
    });

    const result = await updateVolumeAttachmentAction(scope, policyUpdate);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: expect.stringContaining("2.85"),
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects attachment policy updates above the configured ceiling", async () => {
    attachmentReads();
    mocks.discoverComputeCapabilities.mockResolvedValue({
      configuredMicroversionMaximum: "2.84",
      discoveryStatus: "available",
      message: "",
      microversions: { minimum: "2.1", maximum: "2.100" },
      serviceType: "compute",
    });

    const result = await updateVolumeAttachmentAction(scope, policyUpdate);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "service-unavailable",
        message: expect.stringContaining("configured not to request newer"),
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    ["Cinder replaced the attachment", { volume: { ...attachedVolume, attachments: [
      { ...cinderAttachment, attachment_id: replacementAttachmentId },
    ] } }],
    ["Nova reports a different Cinder attachment", { attachment: { ...novaAttachment, attachment_id: replacementAttachmentId } }],
    ["Nova omits the attachment ID at 2.89", { attachment: { ...novaAttachment, attachment_id: undefined } }],
    ["the services disagree on the device", { attachment: { ...novaAttachment, device: "/dev/vdc" } }],
    ["the instance is locked", { server: { ...attachedServer, locked: true } }],
    ["the instance is busy", { server: { ...attachedServer, "OS-EXT-STS:task_state": "rebuilding" } }],
    ["the attachment is the root disk", { server: { ...attachedServer, "OS-EXT-SRV-ATTR:root_device_name": "vdb" } }],
    ["a volume-backed instance does not report its root disk", { server: { ...attachedServer, "OS-EXT-SRV-ATTR:root_device_name": undefined } }],
  ])("does not detach if %s", async (_reason, overrides) => {
    attachmentReads(overrides);
    await expect(detachVolumeAction(scope, reviewed)).resolves.toMatchObject({
      ok: false,
      error: { code: "conflict", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("blocks attachment changes when either resource belongs to another project", async () => {
    for (const overrides of [
      { volume: { ...attachedVolume, "os-vol-tenant-attr:tenant_id": "project-b" } },
      { server: { ...attachedServer, tenant_id: "project-b" } },
    ]) {
      attachmentReads(overrides);
      await expect(detachVolumeAction(scope, reviewed)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", requestAttempted: false },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not overwrite a changed delete-with-instance setting", async () => {
    attachmentReads({ attachment: { ...novaAttachment, delete_on_termination: true } });
    await expect(updateVolumeAttachmentAction(scope, policyUpdate)).resolves.toMatchObject({
      ok: false, error: { code: "conflict", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("handles a failed preflight as unsent and never retries a write", async () => {
    mocks.openstackRequest.mockRejectedValue(new Error("Service unavailable"));
    await expect(detachVolumeAction(scope, reviewed)).resolves.toMatchObject({
      ok: false, error: { code: "service-error", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects an invalid device tag before contacting Nova", async () => {
    const result = await attachVolumeAction(scope, {
      ...newAttach,
      tag: "not allowed",
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
