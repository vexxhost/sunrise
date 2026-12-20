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

import { listCinderBackupPage } from "./cinder-backup-read-actions";
import { deleteCinderBackup, getCinderBackupDeleteStatus } from "./cinder-backup-delete-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const backupId = "1a2cfe02-2296-4367-a537-16eae9d45d63";
const volumeId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherId = "ad659c69-c0a0-4b56-8b09-32b5e5dab4dd";
const backup = { id: backupId, status: "available", name: "Fixture backup", volume_id: volumeId, has_dependent_backups: false };
const inventory = { cursor: null, volumeId: null, status: null, name: null };
const input = { backupId, inventory };
const reference = { id: backupId, volumeId, name: backup.name };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUNRISE_SESSION_SECRET", "test-cinder-backup-delete-cursor-secret");
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.request.mockResolvedValue({ backups: [backup] });
  mock.mutate.mockImplementation(async ({ transform }) => mutationSuccess({ scope, data: transform(null, 202), message: "Requested" }));
});
afterEach(() => vi.unstubAllEnvs());

describe("normal Cinder backup deletion", () => {
  it.each(["available", "error"])("revalidates and deletes a project backup in %s without force", async (status) => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, status }] });
    await expect(deleteCinderBackup(scope, input)).resolves.toMatchObject({
      ok: true, scope, data: { id: backupId, sourceId: volumeId, backupName: backup.name },
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      regionId: scope.regionId, path: "/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc",
    }));
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "DELETE", path: `/backups/${backupId}`, apiVersion: "volume 3.0",
    }));
    expect(mock.mutate.mock.calls[0][0]).not.toHaveProperty("body");
    expect(() => mock.mutate.mock.calls[0][0].transform(null, 200)).toThrow();
  });

  it("revalidates the selected backup on its filtered continuation page", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, id: otherId }], backups_links: [{ rel: "next" }] });
    const first = await listCinderBackupPage(scope, null, volumeId, "available");
    if (!first.ok || !first.data.nextCursor) throw new Error("Missing fixture cursor");
    await expect(deleteCinderBackup(scope, {
      ...input, inventory: { ...inventory, cursor: first.data.nextCursor, volumeId, status: "available" },
    })).resolves.toMatchObject({ ok: true });
    expect(mock.request.mock.calls[1][0].path).toContain(`volume_id=${volumeId}&status=available&marker=${otherId}`);
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });

  it.each([{ force: true }, { backupId: "../action" }, { backupId: [backupId] }])("rejects unsafe input %j", async (patch) => {
    await expect(deleteCinderBackup(scope, { ...input, ...patch })).resolves.toMatchObject({ ok: false });
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { status: "deleting" }, { status: "restoring" }, { status: "creating" }, { status: "error_deleting" },
    { has_dependent_backups: true }, { has_dependent_backups: undefined }, { id: otherId },
    { "os-backup-project-attr:project_id": "another-project" },
  ])("fails closed if the selected backup cannot be verified or deleted: %j", async (patch) => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, ...patch }] });
    await expect(deleteCinderBackup(scope, input)).resolves.toMatchObject({ ok: false });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not write or imply submission when the active context changed", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: mutationFailure({
      code: "context-changed", message: "Changed project", retryable: false,
    }) });
    await expect(deleteCinderBackup(scope, input)).resolves.toMatchObject({ ok: false, error: { code: "context-changed", requestAttempted: false } });
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not forward internal Cinder error details", async () => {
    mock.mutate.mockResolvedValueOnce(mutationFailure({
      code: "validation-failed", status: 400, message: "Private backend details", retryable: false,
    }, scope));
    const result = await deleteCinderBackup(scope, input);
    expect(result).toMatchObject({ ok: false, error: { status: 400, message: expect.stringContaining("current status and dependencies") } });
    expect(JSON.stringify(result)).not.toContain("Private backend details");
  });
});

describe("Cinder backup deletion readback", () => {
  it.each([["deleting", "pending"], ["error", "pending"], ["error_deleting", "failed"]])(
    "maps the exact project backup in %s to %s without checking the source volume", async (status, data) => {
      mock.request.mockResolvedValueOnce({ backups: [{ ...backup, status }] });
      await expect(getCinderBackupDeleteStatus(scope, reference)).resolves.toMatchObject({ ok: true, data });
      expect(mock.request).toHaveBeenCalledTimes(1);
    },
  );

  it("requires both a scoped listing without the exact backup and a detail 404", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, id: otherId }] })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Missing backup"));
    await expect(getCinderBackupDeleteStatus(scope, reference)).resolves.toMatchObject({ ok: true, data: "succeeded", scope });
    expect(mock.request.mock.calls[0][0].path).toContain(`volume_id=${volumeId}&name=Fixture+backup`);
    expect(mock.request.mock.calls[1][0].path).toBe(`/backups/${backupId}`);
  });

  it("does not treat a renamed backup as deleted", async () => {
    mock.request.mockResolvedValueOnce({ backups: [] })
      .mockResolvedValueOnce({ backup: { ...backup, name: "Renamed backup" } });
    await expect(getCinderBackupDeleteStatus(scope, reference)).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([[403, "permission-denied", false], [503, "service-unavailable", true]])(
    "does not confirm removal after a detail %s", async (status, code, retryable) => {
      mock.request.mockResolvedValueOnce({ backups: [] })
        .mockRejectedValueOnce(new OpenStackRequestError(status, "Cinder error"));
      await expect(getCinderBackupDeleteStatus(scope, reference)).resolves.toMatchObject({ ok: false, error: { code, retryable } });
    },
  );

  it("does not settle from an exact ID with explicitly foreign ownership", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, status: "error_deleting", "os-backup-project-attr:project_id": "project-b" }] });
    await expect(getCinderBackupDeleteStatus(scope, reference)).resolves.toMatchObject({ ok: false });
    expect(mock.request).toHaveBeenCalledTimes(1);
    expect(mock.mutate).not.toHaveBeenCalled();
  });
});
