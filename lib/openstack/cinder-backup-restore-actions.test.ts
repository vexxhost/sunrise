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
import { restoreCinderBackupToNewVolume } from "./cinder-backup-restore-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const backupId = "1a2cfe02-2296-4367-a537-16eae9d45d63";
const sourceId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const destId = "ad659c69-c0a0-4b56-8b09-32b5e5dab4dd";
const backup = { id: backupId, status: "available", name: "Fixture backup", size: 12, volume_id: sourceId };
const inventory = { cursor: null, volumeId: null, status: null, name: null };
const source = { backupId, size: 12, name: "Recovered disk", inventory };
const restore = { backup_id: backupId, volume_id: destId, volume_name: source.name };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUNRISE_SESSION_SECRET", "test-cinder-backup-restore-cursor-secret");
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.request.mockResolvedValue({ backups: [backup] });
  mock.mutate.mockImplementation(async ({ transform }) => mutationSuccess({
    scope, data: transform({ restore }, 202), message: "Requested",
  }));
});
afterEach(() => vi.unstubAllEnvs());

describe("restore Cinder backup to a new volume", () => {
  it("rechecks the scoped backup and sends only the destination name, without reading the source volume", async () => {
    await expect(restoreCinderBackupToNewVolume(scope, { ...source, name: ` ${source.name} ` })).resolves.toMatchObject({
      ok: true, data: { id: destId, backupId, name: source.name }, scope,
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      regionId: scope.regionId, path: "/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc",
    }));
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      scope, method: "POST", path: `/backups/${backupId}/restore`, apiVersion: "volume 3.0",
      body: { restore: { name: source.name } },
    }));
  });

  it("can restore an imported backup with no source volume", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, volume_id: null }] });
    await expect(restoreCinderBackupToNewVolume(scope, source)).resolves.toMatchObject({ ok: true });
    expect(mock.request).toHaveBeenCalledTimes(1);
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });

  it("revalidates the selected backup on its filtered continuation page", async () => {
    const marker = { ...backup, id: sourceId };
    mock.request.mockResolvedValueOnce({ backups: [marker], backups_links: [{ rel: "next" }] });
    const first = await listCinderBackupPage(scope, null, sourceId, "available");
    if (!first.ok || !first.data.nextCursor) throw new Error("Missing fixture cursor");
    await expect(restoreCinderBackupToNewVolume(scope, {
      ...source, inventory: { ...inventory, cursor: first.data.nextCursor, volumeId: sourceId, status: "available" },
    })).resolves.toMatchObject({ ok: true });
    expect(mock.request.mock.calls[1][0].path).toContain(`volume_id=${sourceId}&status=available&marker=${sourceId}`);
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });

  it.each([{ volume_id: destId }, { volumeId: destId }, { backupId: "../other" }, { size: 0 }, { name: "  " }])(
    "rejects malformed or in-place restore input %j", async (patch) => {
      await expect(restoreCinderBackupToNewVolume(scope, { ...source, ...patch })).resolves.toMatchObject({ ok: false });
      expect(mock.request).not.toHaveBeenCalled();
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: "restoring" }, { status: "error" }, { size: 13 }, { size: null }, { id: destId },
    { "os-backup-project-attr:project_id": "another-project" },
  ])("fails closed if the backup is not the reviewed available project backup: %j", async (patch) => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup, ...patch }] });
    await expect(restoreCinderBackupToNewVolume(scope, source)).resolves.toMatchObject({ ok: false });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not write when the active context changed or the inventory cannot be read", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: mutationFailure({
      code: "context-changed", message: "Changed project", retryable: false,
    }) });
    await expect(restoreCinderBackupToNewVolume(scope, source)).resolves.toMatchObject({ ok: false, error: { code: "context-changed", requestAttempted: false } });
    expect(mock.request).not.toHaveBeenCalled();
    mock.request.mockRejectedValueOnce(new OpenStackRequestError(503, "Can not read inventory"));
    await expect(restoreCinderBackupToNewVolume(scope, source)).resolves.toMatchObject({ ok: false, error: { requestAttempted: false } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("requires a 202 naming the selected backup and a valid new volume", async () => {
    await restoreCinderBackupToNewVolume(scope, source);
    const { transform } = mock.mutate.mock.calls[0][0];
    expect(() => transform({ restore }, 200)).toThrow();
    expect(() => transform({ restore: { ...restore, backup_id: destId } }, 202)).toThrow();
    expect(() => transform({ restore: { ...restore, volume_id: sourceId } }, 202)).toThrow();
    expect(() => transform({ restore: { ...restore, volume_id: "missing" } }, 202)).toThrow();
    expect(() => transform({ restore: { ...restore, volume_name: "Different name" } }, 202)).toThrow();
  });

  it.each([400, 404])("does not surface a raw Cinder %s that may refer to a created volume", async (status) => {
    mock.mutate.mockResolvedValueOnce(mutationFailure({
      code: status === 404 ? "not-found" : "validation-failed", status, message: "Private backend details", retryable: false,
    }, scope));
    const result = await restoreCinderBackupToNewVolume(scope, source);
    expect(result).toMatchObject({ ok: false, destinationMayExist: true, error: { status, message: expect.stringContaining("check Volumes") } });
    expect(JSON.stringify(result)).not.toContain("Private backend details");
  });
});
