import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getCinderVolumeCreateStatus, getCinderVolumeDeleteBatchStatus, getCinderVolumeDeleteStatus, getCinderVolumeRestoreStatus } from "./cinder-volume-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const anotherId = "1a2cfe02-2296-4367-a537-16eae9d45d63";
const failedId = "ad659c69-c0a0-4b56-8b09-32b5e5dab4dd";

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Cinder volume creation status", () => {
  it.each([
    ["creating", "pending"],
    ["downloading", "pending"],
    ["available", "succeeded"],
    ["in-use", "succeeded"],
    ["error", "failed"],
    ["error_deleting", "pending"],
  ])(
    "maps %s to %s without forwarding the volume payload",
    async (status, expected) => {
      mock.read.mockResolvedValue({
        volume: {
          id,
          "os-vol-tenant-attr:tenant_id": scope.projectId,
          status,
          "os-vol-host-attr:host": "internal host",
        },
      });
      const result = await getCinderVolumeCreateStatus(scope, id.toUpperCase());
      expect(result).toMatchObject({ ok: true, data: expected });
      expect(mock.read).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          serviceType: "volumev3",
          path: `/volumes/${id}`,
          regionId: scope.regionId,
          apiVersion: "volume 3.0",
        }),
      );
      expect(JSON.stringify(result)).not.toContain("internal host");
    },
  );

  it.each(["project-b", undefined])(
    "ignores an otherwise available volume with unverified owner %s",
    async (projectId) => {
      mock.read.mockResolvedValue({
        volume: {
          id,
          status: "available",
          "os-vol-tenant-attr:tenant_id": projectId,
        },
      });
      await expect(
        getCinderVolumeCreateStatus(scope, id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not read Cinder when the project changes or when storage is disabled", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { code: "context-changed" },
      },
    );
    mock.enabled.mockReturnValue(false);
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { code: "service-unavailable", retryable: false },
      },
    );
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("does not treat a transient 404 as a creation failure", async () => {
    mock.read.mockRejectedValue(new OpenStackRequestError(404, "Not found"));
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { retryable: true },
      },
    );
  });

  it("preserves auth redirects", async () => {
    mock.read.mockImplementation(() => redirect("/auth/refresh"));
    await expect(getCinderVolumeCreateStatus(scope, id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});

describe("Cinder backup restore status", () => {
  it.each([
    ["restoring-backup", "pending"], ["creating", "pending"], ["available", "succeeded"], ["in-use", "succeeded"],
    ["error", "failed"], ["error_restoring", "failed"], ["deleting", "unverified"],
  ])("maps the new volume's %s status to %s", async (status, data) => {
    mock.read.mockResolvedValueOnce({ volume: { id, status, "os-vol-tenant-attr:tenant_id": scope.projectId } });
    await expect(getCinderVolumeRestoreStatus(scope, id)).resolves.toMatchObject({ ok: true, data });
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: `/volumes/${id}` }));
  });

  it("never settles from a ready volume in another project", async () => {
    mock.read.mockResolvedValueOnce({ volume: { id, status: "available", "os-vol-tenant-attr:tenant_id": "project-b" } });
    await expect(getCinderVolumeRestoreStatus(scope, id)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });
});

describe("Cinder volume deletion status", () => {
  it.each([
    ["available", "pending"], ["deleting", "pending"], ["error", "pending"],
    ["error_deleting", "failed"], ["deleted", "succeeded"],
  ])("maps an exact, owned volume in %s to %s", async (status, data) => {
    mock.read.mockResolvedValue({ volume: { id, status, "os-vol-tenant-attr:tenant_id": scope.projectId } });
    await expect(getCinderVolumeDeleteStatus(scope, id)).resolves.toMatchObject({ ok: true, data });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([[anotherId, scope.projectId], [id, "another-project"], [id, undefined]])(
    "does not confirm deletion for an unmatched volume %s / %s",
    async (responseId, projectId) => {
      mock.read.mockResolvedValue({ volume: { id: responseId, status: "deleted", "os-vol-tenant-attr:tenant_id": projectId } });
      await expect(getCinderVolumeDeleteStatus(scope, id)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
    },
  );

  it.each([[[], "succeeded"], [[{ id }], "pending"]])(
    "checks the scoped inventory through the next page after a detail 404",
    async (volumes, data) => {
      mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
        .mockResolvedValueOnce({ volumes: [{ id: anotherId }], volumes_links: [{ rel: "next", href: "not-used" }] })
        .mockResolvedValueOnce({ volumes });
      await expect(getCinderVolumeDeleteStatus(scope, id)).resolves.toMatchObject({ ok: true, data });
      const base = "/volumes?all_tenants=0&limit=100&sort_key=id&sort_dir=asc";
      expect(mock.read.mock.calls.map(([request]) => request.path)).toEqual([
        `/volumes/${id}`, base, `${base}&marker=${anotherId}`,
      ]);
    },
  );

  it.each([401, 403, 404, 503])("never reports success when the inventory returns %s", async (status) => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
      .mockRejectedValueOnce(new OpenStackRequestError(status, "Read failed"));
    await expect(getCinderVolumeDeleteStatus(scope, id)).resolves.toMatchObject({
      ok: false, error: { retryable: status >= 404 },
    });
  });

  it("does not interpret a malformed inventory as an empty one", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
      .mockResolvedValueOnce({});
    await expect(getCinderVolumeDeleteStatus(scope, id)).resolves.toMatchObject({
      ok: false, error: { retryable: false },
    });
  });
});

describe("Cinder bulk volume deletion readback", () => {
  it("scans the scoped inventory once for multiple exact 404s and retains an explicit failure", async () => {
    mock.read.mockImplementation(async ({ path }) => {
      if (path === `/volumes/${failedId}`) return {
        volume: { id: failedId, status: "error_deleting", "os-vol-tenant-attr:tenant_id": scope.projectId },
      };
      if (path.startsWith("/volumes?")) return { volumes: path.includes("marker=") ? [] : [{ id: anotherId }] };
      throw new OpenStackRequestError(404, "Missing");
    });
    await expect(getCinderVolumeDeleteBatchStatus(scope, [
      { id, requestId: "req-deleted" }, { id: anotherId }, { id: failedId },
    ])).resolves.toMatchObject({ ok: true, data: expect.arrayContaining([
      { id, requestId: "req-deleted", outcome: "succeeded" }, { id: failedId, outcome: "failed" },
    ]) });
    expect(mock.guard).toHaveBeenCalledTimes(1);
    expect(mock.read.mock.calls.slice(3).map(([request]) => request.path)).toEqual([
      "/volumes?all_tenants=0&limit=100&sort_key=id&sort_dir=asc",
      `/volumes?all_tenants=0&limit=100&sort_key=id&sort_dir=asc&marker=${anotherId}`,
    ]);
    const result = await getCinderVolumeDeleteBatchStatus(scope, [{ id: anotherId }]);
    expect(result).toMatchObject({ ok: true, data: [] });
  });

  it("does not mark mismatched, unreadable, or retryable targets as deleted", async () => {
    mock.read.mockImplementation(async ({ path }) => {
      if (path === `/volumes/${id}`) return {
        volume: { id, status: "deleted", "os-vol-tenant-attr:tenant_id": "another-project" },
      };
      if (path === `/volumes/${anotherId}`) throw new OpenStackRequestError(404, "Missing");
      if (path === `/volumes/${failedId}`) throw new OpenStackRequestError(429, "Retry");
      throw new OpenStackRequestError(403, "Denied");
    });
    await expect(getCinderVolumeDeleteBatchStatus(scope, [{ id }, { id: anotherId }, { id: failedId }]))
      .resolves.toMatchObject({ ok: true, data: [{ id, outcome: "unverified" }, { id: anotherId, outcome: "unverified" }] });
  });

  it("rejects duplicate or already-resolved targets and makes no reads after a scope change", async () => {
    await expect(getCinderVolumeDeleteBatchStatus(scope, [{ id }, { id: id.toUpperCase() }])).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    await expect(getCinderVolumeDeleteBatchStatus(scope, [{ id, outcome: "succeeded" }])).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getCinderVolumeDeleteBatchStatus(scope, [{ id }])).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });
});
