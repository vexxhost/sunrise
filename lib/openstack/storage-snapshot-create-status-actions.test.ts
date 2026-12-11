import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  readCinder: vi.fn(),
  readManila: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.readCinder }));
vi.mock("./manila-server", () => ({ getShareSnapshot: mock.readManila }));
vi.mock("./capabilities-server", () => ({ CINDER_BASELINE_MICROVERSION: "3.0" }));

import { getStorageSnapshotCreateStatus } from "./storage-snapshot-create-status-actions";

const scope = {
  projectId: "46c46c4d397f48728e0affe7c1fe5c40",
  regionId: "RegionOne",
};
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const sourceId = "1901c75e-44ee-4e88-9763-99116fec51e8";
const otherId = "99d00d5c-59d1-4efa-bb61-3941f75d260b";
const owner = "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40";

describe.each(["volume-snapshot-create", "share-snapshot-create"] as const)("%s readback", (kind) => {
  const isVolume = kind === "volume-snapshot-create";
  const read = isVolume ? mock.readCinder : mock.readManila;
  const status = () => getStorageSnapshotCreateStatus(scope, kind, id.toUpperCase(), sourceId);
  const snapshot = ({
    snapshotId = id,
    source = sourceId,
    project = owner,
    state = "available",
  }: { snapshotId?: string; source?: string; project?: string | null; state?: string } = {}) => {
    const data = { id: snapshotId, status: state, provider_location: "private-backend-value" };
    return isVolume
      ? { snapshot: { ...data, volume_id: source, "os-extended-snapshot-attributes:project_id": project } }
      : { ...data, share_id: source, project_id: project };
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["creating", "pending"],
    ["AVAILABLE", "succeeded"],
    ["error", "failed"],
    ["deleting", "unverified"],
    ["error_deleting", "unverified"],
    ["restoring", "unverified"],
  ])("maps %s to %s without returning the snapshot payload", async (state, expected) => {
    read.mockResolvedValue(snapshot({ state }));
    const result = await status();
    expect(result).toMatchObject({ ok: true, scope, data: expected });
    expect(JSON.stringify(result)).not.toContain("private-backend-value");
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.enabled).toHaveBeenCalledExactlyOnceWith({}, isVolume ? "volume" : "share", scope.regionId);
    if (isVolume) {
      expect(mock.readCinder).toHaveBeenCalledExactlyOnceWith({
        regionId: scope.regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: "volume 3.0",
        path: `/snapshots/${id}`,
        errorMode: "throw",
      });
      expect(mock.readManila).not.toHaveBeenCalled();
    } else {
      expect(mock.readManila).toHaveBeenCalledExactlyOnceWith(id);
      expect(mock.readCinder).not.toHaveBeenCalled();
    }
  });

  it.each([
    { snapshotId: otherId },
    { source: otherId },
    { project: "foreign-project" },
    { project: null },
  ])("cannot settle a snapshot with unverified identity (%j)", async (overrides) => {
    read.mockResolvedValue(snapshot(overrides));
    await expect(status()).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found", retryable: false },
    });
  });

  it.each([
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [429, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not report a creation failure for HTTP %s", async (httpStatus, code, retryable) => {
    read.mockRejectedValue(new OpenStackRequestError(httpStatus, "private upstream error"));
    const result = await status();
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream error");
  });

  it("retries network errors and preserves auth redirects", async () => {
    read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("unreachable")));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(status()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });

  it("does not read the service for invalid input, changed scope, or a disabled service", async () => {
    await expect(getStorageSnapshotCreateStatus(scope, kind, id, "invalid"))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(getStorageSnapshotCreateStatus(scope, "unsupported", id, sourceId))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(status()).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: false },
    });
    expect(read).not.toHaveBeenCalled();
  });
});
