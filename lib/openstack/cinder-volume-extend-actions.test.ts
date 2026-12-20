import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), read: vi.fn(), mutate: vi.fn(), enabled: vi.fn(), discover: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0", discoverBlockStorageCapabilities: mock.discover,
}));

import { extendCinderVolume, getCinderVolumeExtendStatus } from "./cinder-volume-extend-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const name = "QA volume";
const target = { id, previousSize: 1, size: 2 };
const volume = { id, size: 1, status: "available", "os-vol-tenant-attr:tenant_id": scope.projectId, name, attachments: [] };
const serverId = "6a915cdd-ad25-4097-a587-c81bb3038ff7";
const attachmentId = "5562e6a1-efea-435a-8fd1-b38293349f34";
const attachment = { serverId, attachmentId };
const attachedTarget = { ...target, attachment };
const cinderAttachment = { volume_id: id, server_id: serverId, attachment_id: attachmentId, device: "/dev/vdb" };
const attachedVolume = {
  ...volume, status: "in-use", multiattach: false, bootable: "false", attachments: [cinderAttachment],
};
const server = {
  id: serverId, tenant_id: scope.projectId, status: "ACTIVE", "OS-EXT-STS:task_state": null,
};
const novaAttachment = { serverId, volumeId: id, device: cinderAttachment.device };
const capabilities = { discoveryStatus: "available", microversions: { minimum: "3.0", maximum: "3.71" } };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.read.mockResolvedValue({ volume });
  mock.discover.mockResolvedValue(capabilities);
  mock.mutate.mockImplementation(async ({ transform }) => ({ ok: true, data: transform(null, 202), scope }));
});

describe("detached Cinder volume extension", () => {
  it("submits only the exact size after confirming a fresh detached, owned volume", async () => {
    await expect(extendCinderVolume(scope, { ...target, id: id.toUpperCase() }))
      .resolves.toMatchObject({ ok: true, data: { ...target, name } });
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/volumes/${id}`, regionId: scope.regionId, apiVersion: "volume 3.0",
    }));
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: `/volumes/${id}/action`, apiVersion: "volume 3.0",
      body: { "os-extend": { new_size: 2 } },
    }));
    expect(mock.discover).not.toHaveBeenCalled();
    expect(() => mock.mutate.mock.calls[0][0].transform(null, 200)).toThrow();
  });

  it.each([0, 1, 1.5, 1_048_577, "2"])("does not submit invalid growth to %s", async (size) => {
    await expect(extendCinderVolume(scope, { ...target, size })).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { status: "in-use" }, { status: "extending" }, { status: "error_extending" },
    { attachments: [{}] }, { size: 3 },
  ])("rejects stale or ineligible targets with %j", async (update) => {
    mock.read.mockResolvedValueOnce({ volume: { ...volume, ...update } });
    await expect(extendCinderVolume(scope, target)).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([{ id: "1a2cfe02-2296-4367-a537-16eae9d45d63" },
    { "os-vol-tenant-attr:tenant_id": "project-b" }, { "os-vol-tenant-attr:tenant_id": undefined }])(
    "does not mutate or settle a mismatched volume even if otherwise eligible (%j)", async (update) => {
      mock.read.mockResolvedValue({ volume: { ...volume, ...update } });
      for (const action of [extendCinderVolume, getCinderVolumeExtendStatus]) {
        await expect(action(scope, target)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
      }
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it("does not contact Cinder on a changed session or disabled Block Storage service", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(extendCinderVolume(scope, target)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValue(false);
    await expect(getCinderVolumeExtendStatus(scope, target)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });
});

describe("attached Cinder volume extension", () => {
  it("uses 3.42 and requires the same project-owned active Nova instance and data attachment", async () => {
    mock.read.mockResolvedValueOnce({ volume: attachedVolume })
      .mockResolvedValueOnce({ server }).mockResolvedValueOnce({ volumeAttachment: novaAttachment });
    await expect(extendCinderVolume(scope, attachedTarget)).resolves.toMatchObject({
      ok: true, data: { ...attachedTarget, name },
    });
    expect(mock.read.mock.calls.map(([{ path, apiVersion }]) => ({ path, apiVersion }))).toEqual([
      { path: `/volumes/${id}`, apiVersion: "volume 3.42" },
      { path: `/servers/${serverId}`, apiVersion: "compute 2.1" },
      { path: `/servers/${serverId}/os-volume_attachments/${id}`, apiVersion: "compute 2.1" },
    ]);
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: `/volumes/${id}/action`, apiVersion: "volume 3.42",
      body: { "os-extend": { new_size: 2 } },
    }));
  });

  it.each([
    { ...capabilities, microversions: { minimum: "3.0", maximum: "3.41" } },
    { ...capabilities, configuredMicroversionMaximum: "3.41" },
    { discoveryStatus: "unavailable" },
  ])("rejects unavailable or unconfirmed microversion support (%j)", async (discovered) => {
    mock.discover.mockResolvedValue(discovered);
    await expect(extendCinderVolume(scope, attachedTarget)).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable" },
    });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { attachments: [] }, { attachments: [cinderAttachment, cinderAttachment] },
    { attachments: [{ ...cinderAttachment, attachment_id: serverId }] },
    { attachments: [{ ...cinderAttachment, volume_id: serverId }] },
    { bootable: "true" }, { bootable: undefined },
    { multiattach: true }, { multiattach: undefined },
    { status: "available" }, { size: 3 },
  ])("does not submit after an ineligible or changed Cinder fact (%j)", async (change) => {
    mock.read.mockResolvedValueOnce({ volume: { ...attachedVolume, ...change } });
    await expect(extendCinderVolume(scope, attachedTarget)).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mock.read).toHaveBeenCalledTimes(1);
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { tenant_id: "another-project" }, { status: "SHUTOFF" },
    { "OS-EXT-STS:task_state": "rebooting" }, { "OS-EXT-SRV-ATTR:root_device_name": "/dev/vdb" },
  ])("rejects an unsafe or foreign Nova instance (%j)", async (change) => {
    mock.read.mockResolvedValueOnce({ volume: attachedVolume }).mockResolvedValueOnce({ server: { ...server, ...change } });
    await expect(extendCinderVolume(scope, attachedTarget)).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not submit if Nova reports a different attached device", async () => {
    mock.read.mockResolvedValueOnce({ volume: attachedVolume }).mockResolvedValueOnce({ server })
      .mockResolvedValueOnce({ volumeAttachment: { ...novaAttachment, device: "/dev/vdc" } });
    await expect(extendCinderVolume(scope, attachedTarget)).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["in-use", 1, [cinderAttachment], "pending"],
    ["extending", 2, [cinderAttachment], "pending"],
    ["in-use", 2, [cinderAttachment], "succeeded"],
    ["error_extending", 1, [cinderAttachment], "failed"],
    ["in-use", 3, [cinderAttachment], "unverified"],
    ["available", 2, [], "unverified"],
    ["in-use", 2, [{ ...cinderAttachment, attachment_id: serverId }], "unverified"],
  ])("observes only the requested attached result for %s at %i GiB (%j)", async (status, size, attachments, data) => {
    mock.read.mockResolvedValueOnce({ volume: { ...attachedVolume, status, size, attachments } });
    await expect(getCinderVolumeExtendStatus(scope, attachedTarget)).resolves.toMatchObject({ ok: true, data });
    expect(mock.read).toHaveBeenCalledTimes(1);
    expect(mock.mutate).not.toHaveBeenCalled();
  });
});

describe("Cinder extension readback", () => {
  it.each([
    ["extending", 1, "pending"], ["extending", 2, "pending"], ["available", 1, "pending"],
    ["available", 2, "succeeded"], ["in-use", 2, "succeeded"], ["available", 3, "unverified"],
    ["error_extending", 1, "failed"], ["error_extending", 2, "unverified"],
    ["error", 1, "unverified"], ["deleting", 2, "unverified"],
  ])("maps %s at size %i to %s", async (status, size, data) => {
    mock.read.mockResolvedValueOnce({ volume: { ...volume, status, size } });
    await expect(getCinderVolumeExtendStatus(scope, target)).resolves.toMatchObject({ ok: true, data });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([[404, false], [403, false], [429, true], [503, true]])("keeps HTTP %i distinct from a failed extension", async (status, retryable) => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(status, "Read failed"));
    await expect(getCinderVolumeExtendStatus(scope, target)).resolves.toMatchObject({ ok: false, error: { retryable } });
  });
});
