import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./manila-server", () => ({
  MANILA_SERVICE: { serviceType: "sharev2", serviceName: "manila" },
}));
vi.mock("./capabilities-server", () => ({ CINDER_BASELINE_MICROVERSION: "3.0" }));

import { getCinderSnapshotDeleteBatchStatus, getStorageSnapshotStatus } from "./storage-snapshot-status-actions";

const scope = {
  projectId: "46c46c4d397f48728e0affe7c1fe5c40",
  regionId: "RegionOne",
};
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const sourceId = "1901c75e-44ee-4e88-9763-99116fec51e8";
const otherId = "99d00d5c-59d1-4efa-bb61-3941f75d260b";
const owner = "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40";

describe("bulk Cinder snapshot deletion", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it("checks one scoped inventory for all missing details without marking a still-visible snapshot as deleted", async () => {
    mock.read.mockImplementation(async ({ path }) => {
      if (path.startsWith("/snapshots?")) return { snapshots: path.includes("marker=") ? [] : [{ id: otherId }] };
      throw new OpenStackRequestError(404, "Missing");
    });
    await expect(getCinderSnapshotDeleteBatchStatus(scope, [{ id, sourceId }, { id: otherId, sourceId }]))
      .resolves.toMatchObject({ ok: true, data: [{ id, outcome: "succeeded" }] });
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.read.mock.calls.map(([request]) => request.path)).toEqual([
      `/snapshots/${id}`, `/snapshots/${otherId}`, "/snapshots?all_tenants=0&limit=100&sort_key=id&sort_dir=asc",
      `/snapshots?all_tenants=0&limit=100&sort_key=id&sort_dir=asc&marker=${otherId}`,
    ]);
  });

  it("keeps exact per-snapshot outcomes and does not mistake a different source or owner for deletion", async () => {
    mock.read.mockResolvedValueOnce({ snapshot: { id, volume_id: sourceId, status: "error_deleting", "os-extended-snapshot-attributes:project_id": owner } });
    mock.read.mockResolvedValueOnce({ snapshot: { id: otherId, volume_id: id, status: "deleted", "os-extended-snapshot-attributes:project_id": owner } });
    mock.read.mockResolvedValueOnce({ snapshot: { id: sourceId, volume_id: id, status: "deleted", "os-extended-snapshot-attributes:project_id": "other-project" } });
    await expect(getCinderSnapshotDeleteBatchStatus(scope, [{ id, sourceId, requestId: "req-test" },
      { id: otherId, sourceId }, { id: sourceId, sourceId: id }])).resolves.toMatchObject({ ok: true, data: [
      { id, requestId: "req-test", outcome: "failed" },
      { id: otherId, outcome: "unverified" },
      { id: sourceId, outcome: "unverified" },
    ] });
    expect(mock.read).toHaveBeenCalledTimes(3);
  });

  it("rejects incomplete or duplicate receipts and does not read after a scope change", async () => {
    for (const receipt of [[{ id }], [{ id, sourceId, outcome: "succeeded" }], [{ id, sourceId }, { id: id.toUpperCase(), sourceId }]]) {
      await expect(getCinderSnapshotDeleteBatchStatus(scope, receipt)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getCinderSnapshotDeleteBatchStatus(scope, [{ id, sourceId }])).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });
});

describe.each(["volume-snapshot-create", "share-snapshot-create"] as const)("%s readback", (kind) => {
  const isVolume = kind === "volume-snapshot-create";
  const { read } = mock;
  const path = isVolume ? "/snapshots" : `/${scope.projectId}/snapshots`;
  const status = () => getStorageSnapshotStatus(scope, kind, id.toUpperCase(), sourceId);
  const deletionStatus = () => getStorageSnapshotStatus(
    scope, isVolume ? "volume-snapshot-delete" : "share-snapshot-delete", id, sourceId,
  );
  const snapshot = ({
    snapshotId = id,
    source = sourceId,
    project = owner,
    state = "available",
  }: { snapshotId?: string; source?: string; project?: string | null; state?: string } = {}) => {
    const data = { id: snapshotId, status: state, provider_location: "private-backend-value" };
    return isVolume
      ? { snapshot: { ...data, volume_id: source, "os-extended-snapshot-attributes:project_id": project } }
      : { snapshot: { ...data, share_id: source, project_id: project } };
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
      expect(read).toHaveBeenCalledExactlyOnceWith({
        regionId: scope.regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: "volume 3.0",
        path: `/snapshots/${id}`,
        errorMode: "throw",
      });
    } else {
      expect(read).toHaveBeenCalledExactlyOnceWith({
        regionId: scope.regionId,
        serviceType: "sharev2",
        serviceName: "manila",
        apiVersion: "2.51",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
        path: `${path}/${id}`,
        errorMode: "throw",
      });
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

  it.each([
    ["deleting", "pending"], ["available", "pending"], ["error", "pending"],
    ["deferred_deleting", "pending"], ["error_deferred_deleting", "pending"],
    ["deleted", "succeeded"], ["error_deleting", "failed"],
  ] as const)("checks deletion in state %s without returning the payload", async (state, data) => {
    read.mockResolvedValue(snapshot({ state }));
    const result = await deletionStatus();
    expect(result).toMatchObject({ ok: true, data, message: "Snapshot deletion status checked." });
    expect(JSON.stringify(result)).not.toContain("private-backend-value");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not mistake a different owner for a removed snapshot", async () => {
    read.mockResolvedValue(snapshot({ project: "other-project" }));
    await expect(deletionStatus()).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("confirms absence only after reaching the end of the project inventory", async () => {
    read.mockRejectedValueOnce(new OpenStackRequestError(404, "snapshot missing"))
      .mockResolvedValueOnce({ snapshots: [{ id: otherId }] })
      .mockResolvedValueOnce({ snapshots: [] });
    await expect(deletionStatus()).resolves.toMatchObject({ ok: true, data: "succeeded" });
    const list = `${path}?all_tenants=0&limit=100&sort_key=id&sort_dir=asc`;
    expect(read).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: list }));
    expect(read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: list + (isVolume ? `&marker=${otherId}` : "&offset=1"),
    }));
  });

  it("keeps polling if the supposedly missing snapshot is on a later page", async () => {
    read.mockRejectedValueOnce(new OpenStackRequestError(404, "snapshot missing"))
      .mockResolvedValueOnce({ snapshots: [{ id: otherId }] })
      .mockResolvedValueOnce({ snapshots: [{ id }] });
    await expect(deletionStatus()).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not claim an incomplete inventory proves absence", async () => {
    read.mockRejectedValueOnce(new OpenStackRequestError(404, "snapshot missing"))
      .mockResolvedValueOnce({ snapshots: [{ id: otherId }] })
      .mockResolvedValueOnce({ snapshots: [{ id: otherId }] });
    await expect(deletionStatus()).resolves.toMatchObject({ ok: true, data: "unverified" });
  });

  it.each([403, 404, 503])("does not infer removal when the inventory fails with HTTP %s", async (code) => {
    read.mockRejectedValueOnce(new OpenStackRequestError(404, "snapshot missing"))
      .mockRejectedValueOnce(new OpenStackRequestError(code, "inventory unavailable"));
    await expect(deletionStatus()).resolves.toMatchObject({ ok: false, error: { retryable: code !== 403 } });
  });

  it("does not infer removal from a malformed inventory", async () => {
    read.mockRejectedValueOnce(new OpenStackRequestError(404, "snapshot missing"))
      .mockResolvedValueOnce({ some_other_collection: [] });
    await expect(deletionStatus()).resolves.toMatchObject({ ok: false });
  });

  it("does not read the service for invalid input, changed scope, or a disabled service", async () => {
    await expect(getStorageSnapshotStatus(scope, kind, id, "invalid"))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(getStorageSnapshotStatus(scope, "unsupported", id, sourceId))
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
