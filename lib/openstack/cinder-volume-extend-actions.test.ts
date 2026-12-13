import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), read: vi.fn(), mutate: vi.fn(), enabled: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));

import { extendCinderVolume, getCinderVolumeExtendStatus } from "./cinder-volume-extend-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const name = "QA volume";
const target = { id, previousSize: 1, size: 2 };
const volume = { id, size: 1, status: "available", "os-vol-tenant-attr:tenant_id": scope.projectId, name, attachments: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.read.mockResolvedValue({ volume });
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
