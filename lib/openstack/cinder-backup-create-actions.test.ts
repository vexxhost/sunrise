import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mutationFailure, mutationSuccess } from "@/lib/mutations";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(), request: vi.fn(), enabled: vi.fn(), mutate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0", cinderDetailApiVersion: async () => "volume 3.65",
}));

import { createCinderBackup, getCinderBackupCreateStatus } from "./cinder-backup-create-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const volumeId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const id = "1a2cfe02-2296-4367-a537-16eae9d45d63";
const volume = { id: volumeId, size: 12, status: "available", attachments: [], "os-vol-tenant-attr:tenant_id": scope.projectId };
const name = "Nightly & archive";
const create = { volumeId, size: 12, name };
const target = { id, volumeId, name };
const backupRow = (id: string, status = "available") => ({ id, status, name, volume_id: volumeId });
const otherBackupId = (index: number) => `1a2cfe02-2296-4367-a537-${String(index).padStart(12, "0")}`;
const nextLink = { rel: "next" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUNRISE_SESSION_SECRET", "test-cinder-backup-readback-cursor-secret");
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.request.mockResolvedValue({ volume });
  mock.mutate.mockImplementation(async ({ transform }) => mutationSuccess({
    scope, data: transform({ backup: { id } }, 202), message: "Requested",
  }));
});
afterEach(() => vi.unstubAllEnvs());

describe("create a full volume backup", () => {
  it("rechecks the scoped source and sends only the full, detached create request", async () => {
    await expect(createCinderBackup(scope, { ...create, name: ` ${name} `, description: " A copy ", force: true, incremental: true }))
      .resolves.toMatchObject({ ok: true, data: target, scope });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ regionId: scope.regionId, path: `/volumes/${volumeId}` }));
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: "/backups", apiVersion: "volume 3.0",
      body: { backup: { volume_id: volumeId, name, description: "A copy", force: false, incremental: false } },
    }));
    const { transform } = mock.mutate.mock.calls[0][0];
    expect(() => transform({ backup: { id } }, 200)).toThrow();
    expect(() => transform({ backup: { id: "unknown" } }, 202)).toThrow();
  });

  it.each([{ volumeId: "../volumes" }, { size: 0 }, { name: "   " }, { name: "a".repeat(256) }])("rejects malformed input %j", async (patch) => {
    await expect(createCinderBackup(scope, { ...create, ...patch })).resolves.toMatchObject({ ok: false });
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { status: "in-use" }, { attachments: [{}] }, { attachments: undefined }, { size: 13 },
    { "os-vol-tenant-attr:tenant_id": "different-project" }, { "os-vol-tenant-attr:tenant_id": undefined }, { id },
  ])("fails closed when the volume is not the reviewed detached project volume: %j", async (patch) => {
    mock.request.mockResolvedValueOnce({ volume: { ...volume, ...patch } });
    await expect(createCinderBackup(scope, create)).resolves.toMatchObject({ ok: false });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("never writes in a changed scope or disabled region", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: mutationFailure({
      code: "context-changed", message: "Changed project", retryable: false,
    }) });
    await expect(createCinderBackup(scope, create)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValue(false);
    await expect(createCinderBackup(scope, create)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("distinguishes a failed source read from an unconfirmed write", async () => {
    mock.request.mockRejectedValueOnce(new OpenStackRequestError(503, "Backend details"));
    await expect(createCinderBackup(scope, create)).resolves.toMatchObject({ ok: false, error: { requestAttempted: false } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not return raw Cinder validation details", async () => {
    mock.mutate.mockResolvedValueOnce(mutationFailure({
      code: "validation-failed", status: 400, message: "Backend implementation details", retryable: false,
    }, scope));
    const result = await createCinderBackup(scope, create);
    expect(result).toMatchObject({ ok: false, error: { status: 400, message: expect.stringContaining("Cinder rejected backup creation") } });
    expect(JSON.stringify(result)).not.toContain("Backend implementation details");
  });
});

describe("incremental Cinder volume backups", () => {
  const incremental = { ...create, mode: "incremental" };

  it("revalidates an available project backup of the same volume and asks Cinder to pick the parent", async () => {
    mock.request.mockResolvedValueOnce({ volume }).mockResolvedValueOnce({
      backups: [{ ...backupRow(otherBackupId(1)), is_incremental: true }],
    });
    await expect(createCinderBackup(scope, incremental)).resolves.toMatchObject({
      ok: true, data: { ...target, incremental: true },
    });
    const params = new URLSearchParams(mock.request.mock.calls[1][0].path.split("?")[1]);
    expect(Object.fromEntries(params)).toMatchObject({ volume_id: volumeId, status: "available" });
    expect(params.has("all_tenants")).toBe(false);
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "POST", path: "/backups", apiVersion: "volume 3.0",
      body: { backup: { volume_id: volumeId, name, description: undefined, force: false, incremental: true } },
    }));
  });

  it.each([
    { backups: [] }, { backups: [backupRow(id, "creating")] },
    { backups: [{ ...backupRow(id), volume_id: otherBackupId(2) }] },
    { backups: [{ ...backupRow(id), "os-backup-project-attr:project_id": "foreign" }] },
  ])("fails closed without an available backup of that exact volume: %j", async (page) => {
    mock.request.mockResolvedValueOnce({ volume }).mockResolvedValueOnce(page);
    await expect(createCinderBackup(scope, incremental)).resolves.toMatchObject({ ok: false });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("treats a failed parent check as no write attempted", async () => {
    mock.request.mockResolvedValueOnce({ volume }).mockRejectedValueOnce(new OpenStackRequestError(503, "Unavailable"));
    await expect(createCinderBackup(scope, incremental)).resolves.toMatchObject({ ok: false, error: { requestAttempted: false } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([[true, "succeeded"], [false, "unverified"], [undefined, "unverified"]])(
    "settles a ready incremental backup with reported mode %s as %s", async (is_incremental, data) => {
      mock.request.mockResolvedValueOnce({ backups: [{ ...backupRow(id), is_incremental }] });
      await expect(getCinderBackupCreateStatus(scope, { ...target, incremental: true })).resolves.toMatchObject({ ok: true, data });
    },
  );
});

describe("backup creation readback", () => {
  it.each([["creating", "pending"], ["available", "succeeded"], ["error", "failed"], ["deleting", "unverified"]])(
    "maps the exact backup's %s state to %s", async (status, data) => {
      mock.request.mockResolvedValueOnce({ backups: [{ id, name, status, volume_id: volumeId }] });
      await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data, scope });
      const path = mock.request.mock.calls[0][0].path;
      expect(path).toContain("/backups/detail?");
      const params = new URLSearchParams(path.split("?")[1]);
      expect(Object.fromEntries(params)).toMatchObject({ volume_id: volumeId, name, limit: "21" });
      expect(params.has("all_tenants")).toBe(false);
    },
  );

  it("does not settle from another backup with the same name or an explicitly foreign owner", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ id: volumeId, name, status: "available", volume_id: volumeId }] });
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data: "pending" });
    mock.request.mockResolvedValueOnce({ backups: [{ id, name, status: "available", volume_id: volumeId, "os-backup-project-attr:project_id": "different-project" }] });
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: false });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([["available", "succeeded"], ["error", "failed"]])(
    "settles the exact %s backup beyond 20 newer same-name backups", async (status, data) => {
      const newer = Array.from({ length: 20 }, (_, index) => backupRow(otherBackupId(index)));
      const exact = backupRow(id, status);
      mock.request.mockResolvedValueOnce({ backups: [...newer, exact] }).mockResolvedValueOnce({ backups: [exact] });
      await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data, scope });
      expect(mock.request).toHaveBeenCalledTimes(2);
      const params = new URLSearchParams(mock.request.mock.calls[1][0].path.split("?")[1]);
      expect(Object.fromEntries(params)).toMatchObject({ volume_id: volumeId, name, marker: newer[19].id });
      expect(params.has("all_tenants")).toBe(false);
    },
  );

  it("retries from the first page when a continuation marker disappears", async () => {
    const first = backupRow(otherBackupId(1));
    mock.request.mockResolvedValueOnce({ backups: [first], backups_links: [nextLink] })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Missing marker"))
      .mockResolvedValueOnce({ backups: [backupRow(id)] });
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: true },
    });
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data: "succeeded" });
    expect(mock.request.mock.calls[2][0].path).not.toContain("marker=");
  });

  it("stops a cyclic continuation without reporting success or missing the timeout silently", async () => {
    const first = { backups: [backupRow(otherBackupId(1))], backups_links: [nextLink] };
    const second = { backups: [backupRow(otherBackupId(2))], backups_links: [nextLink] };
    mock.request.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(first);
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data: "unverified" });
    expect(mock.request).toHaveBeenCalledTimes(3);
  });

  it("caps the work of an inconclusive scan", async () => {
    for (let i = 0; i < 10; i++) {
      mock.request.mockResolvedValueOnce({ backups: [backupRow(otherBackupId(i))], backups_links: [nextLink] });
    }
    await expect(getCinderBackupCreateStatus(scope, target)).resolves.toMatchObject({ ok: true, data: "unverified" });
    expect(mock.request).toHaveBeenCalledTimes(10);
  });
});
