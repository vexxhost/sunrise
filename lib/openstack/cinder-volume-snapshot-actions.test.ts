import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ guard: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: () => ({
    disabledServices: [],
    disabledServicesByRegion: {},
  }),
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import { listCinderVolumeSnapshotPage } from "./cinder-volume-snapshot-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const volume = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const otherVolume = "cb30f2d5-a938-4fa9-aa11-8538b6c0a23a";
const snapshot = (number: number) => ({
  id: `529095ed-24c9-44f3-b2a7-c4d57d${String(number).padStart(6, "0")}`,
  volume_id: volume,
  name: "root snapshot",
  status: "available",
  size: 12,
  created_at: "2026-12-15T12:00:00Z",
  "os-extended-snapshot-attributes:project_id": scope.projectId,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv(
    "SUNRISE_SESSION_SECRET",
    "test-cinder-snapshot-cursor-signature-secret",
  );
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
});
afterEach(() => vi.unstubAllEnvs());

describe("Cinder per-volume snapshot inventory", () => {
  it("uses Cinder's project-scoped filter and presents only summary fields", async () => {
    const row = { ...snapshot(1), status: "creating", name: null, description: "Recovery point", backend: "not public" };
    mocks.request.mockResolvedValueOnce({ snapshots: [row] });
    const result = await listCinderVolumeSnapshotPage(scope, volume, null);
    expect(result).toMatchObject({
      ok: true,
      data: {
        snapshots: [{ id: row.id, name: null, status: "creating", description: row.description, volume_id: volume }],
        nextCursor: null,
      },
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.snapshots[0]).not.toHaveProperty("backend");
    expect(result.data.snapshots[0]).not.toHaveProperty("os-extended-snapshot-attributes:project_id");
    expect(mocks.guard).toHaveBeenCalledWith(scope);
    expect(mocks.request).toHaveBeenCalledWith({
      apiVersion: "volume 3.0",
      errorMode: "throw",
      path: `/snapshots/detail?volume_id=${volume}&limit=21&sort=created_at%3Adesc%2Cid%3Adesc`,
      regionId: scope.regionId,
      serviceType: "volumev3",
      serviceName: "cinder",
    });
  });

  it("reports an expired continuation separately from an empty volume", async () => {
    mocks.request
      .mockResolvedValueOnce({ snapshots: [snapshot(1)], snapshots_links: [{ rel: "next" }] })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "marker not found"));
    const first = await listCinderVolumeSnapshotPage(scope, volume, null);
    if (!first.ok) throw new Error(first.error.message);
    await expect(listCinderVolumeSnapshotPage(scope, volume, first.data.nextCursor)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found", message: "This snapshot page is no longer available.", retryable: false },
    });
  });

  it("uses the last visible row after a lookahead and keeps the original query filters", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => snapshot(index));
    mocks.request
      .mockResolvedValueOnce({ snapshots: rows })
      .mockResolvedValueOnce({
        snapshots: [rows[20]],
      });
    const result = await listCinderVolumeSnapshotPage(scope, volume, null);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.snapshots).toHaveLength(20);
    expect(result.data.nextCursor).toMatch(new RegExp(`^${rows[19].id}\\.`));
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, result.data.nextCursor),
    ).resolves.toMatchObject({
      ok: true,
      data: { snapshots: [{ id: rows[20].id }], nextCursor: null },
    });
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/snapshots/detail?volume_id=${volume}&limit=21&sort=created_at%3Adesc%2Cid%3Adesc&marker=${rows[19].id}`,
      }),
    );
  });

  it("handles a smaller cloud page cap but does not follow cloud-supplied links", async () => {
    const row = snapshot(1);
    mocks.request
      .mockResolvedValueOnce({
        snapshots: [row],
        snapshots_links: [
          { rel: "next", href: "https://elsewhere.invalid/?marker=ignored" },
        ],
      })
      .mockResolvedValueOnce({ snapshots: [] });
    const result = await listCinderVolumeSnapshotPage(scope, volume, null);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.nextCursor).toMatch(new RegExp(`^${row.id}\\.`));
    await listCinderVolumeSnapshotPage(scope, volume, result.data.nextCursor);
    expect(mocks.request.mock.lastCall?.[0].path).toContain(
      `&marker=${row.id}`,
    );
  });

  it("rejects stale scopes and a cursor from another volume or region before Cinder", async () => {
    mocks.request.mockResolvedValueOnce({
      snapshots: [snapshot(1)],
      snapshots_links: [{ rel: "next" }],
    });
    const result = await listCinderVolumeSnapshotPage(scope, volume, null);
    if (!result.ok) throw new Error(result.error.message);
    const cursor = result.data.nextCursor;

    await expect(
      listCinderVolumeSnapshotPage(scope, otherVolume, cursor),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    const otherScope = { ...scope, regionId: "RegionTwo" };
    mocks.guard.mockResolvedValueOnce({
      ok: true,
      context: { scope: otherScope },
    });
    await expect(
      listCinderVolumeSnapshotPage(otherScope, volume, cursor),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    const changed = {
      ok: false,
      error: { code: "context-changed" },
      scope: otherScope,
    };
    mocks.guard.mockResolvedValueOnce({ ok: false, result: changed });
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, cursor),
    ).resolves.toEqual(changed);
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it.each(
    [
      [{ ...snapshot(1), volume_id: otherVolume }],
      [
        {
          ...snapshot(1),
          "os-extended-snapshot-attributes:project_id": "project-b",
        },
      ],
      [snapshot(1), snapshot(1)],
      [{ ...snapshot(1), size: "unexpected" }],
    ].map((rows) => ({ rows })),
  )("rejects unrelated or invalid rows: $rows", async ({ rows }) => {
    mocks.request.mockResolvedValueOnce({ snapshots: rows });
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
  });

  it("distinguishes no snapshots from a denied or malformed response", async () => {
    mocks.request
      .mockResolvedValueOnce({ snapshots: [] })
      .mockRejectedValueOnce(new OpenStackRequestError(403, "forbidden"))
      .mockResolvedValueOnce(null);
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, null),
    ).resolves.toMatchObject({
      ok: true,
      data: { snapshots: [], nextCursor: null },
    });
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    await expect(
      listCinderVolumeSnapshotPage(scope, volume, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
  });
});
