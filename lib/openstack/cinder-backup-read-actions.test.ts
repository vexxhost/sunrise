import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
  version: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  cinderDetailApiVersion: mock.version,
}));

import { listCinderBackupPage, verifyCinderBackupSources } from "./cinder-backup-read-actions";
import { createCinderPageCursor } from "./cinder-page-cursor.server";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const source = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const otherSource = "232c19ab-219a-4271-9532-6b59ad5097bc";
const snapshot = "cb30f2d5-a938-4fa9-aa11-8538b6c0a23a";
const backup = (index: number) => ({
  id: `529095ed-24c9-44f3-b2a7-c4d57d${String(index).padStart(6, "0")}`,
  name: "Project database",
  status: "available",
  volume_id: source,
  snapshot_id: snapshot,
  size: 12,
  is_incremental: true,
  has_dependent_backups: false,
  created_at: "2026-12-15T12:00:00Z",
  data_timestamp: "2026-12-15T11:00:00Z",
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv(
    "SUNRISE_SESSION_SECRET",
    "test-cinder-backup-cursor-signature-secret",
  );
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.version.mockResolvedValue("volume 3.65");
});
afterEach(() => vi.unstubAllEnvs());

describe("Cinder backup source links", () => {
  const sources = { volumeId: source, snapshotId: snapshot };
  const volume = { id: source, status: "available", "os-vol-tenant-attr:tenant_id": scope.projectId };
  const snapshotData = {
    id: snapshot, volume_id: source, "os-extended-snapshot-attributes:project_id": scope.projectId,
  };

  it("verifies the exact project sources using bounded detail reads", async () => {
    mock.request.mockResolvedValueOnce({ volume }).mockResolvedValueOnce({ snapshot: snapshotData });
    await expect(verifyCinderBackupSources(scope, sources)).resolves.toEqual({ volume: true, snapshot: true });
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.request.mock.calls).toEqual([
      [{ serviceType: "volumev3", serviceName: "cinder", regionId: scope.regionId, apiVersion: "volume 3.0", errorMode: "throw", path: `/volumes/${source}` }],
      [{ serviceType: "volumev3", serviceName: "cinder", regionId: scope.regionId, apiVersion: "volume 3.0", errorMode: "throw", path: `/snapshots/${snapshot}` }],
    ]);
  });

  it.each([
    ["foreign owner", { "os-vol-tenant-attr:tenant_id": "project-b" }, { "os-extended-snapshot-attributes:project_id": "project-b" }],
    ["missing owner", { "os-vol-tenant-attr:tenant_id": undefined }, { "os-extended-snapshot-attributes:project_id": undefined }],
    ["mismatched ID", { id: otherSource }, { id: otherSource }],
  ])("returns no link for a %s", async (_reason, volumePatch, snapshotPatch) => {
    mock.request.mockResolvedValueOnce({ volume: { ...volume, ...volumePatch } })
      .mockResolvedValueOnce({ snapshot: { ...snapshotData, ...snapshotPatch } });
    await expect(verifyCinderBackupSources(scope, sources)).resolves.toEqual({ volume: false, snapshot: false });
  });

  it("checks a snapshot even when its source volume is no longer available", async () => {
    mock.request.mockRejectedValueOnce(new OpenStackConnectionError("Unavailable"))
      .mockResolvedValueOnce({ snapshot: snapshotData });
    await expect(verifyCinderBackupSources(scope, sources)).resolves.toEqual({ volume: false, snapshot: true });
  });

  it("does not link a snapshot belonging to a different source volume", async () => {
    mock.request.mockResolvedValueOnce({ volume })
      .mockResolvedValueOnce({ snapshot: { ...snapshotData, volume_id: otherSource } });
    await expect(verifyCinderBackupSources(scope, sources)).resolves.toEqual({ volume: true, snapshot: false });
  });

  it("skips invalid references, source-less imports, and stale project scope", async () => {
    for (const reference of [
      { volumeId: "not-an-id", snapshotId: snapshot },
      { volumeId: "00000000-0000-0000-0000-000000000000", snapshotId: null },
    ]) {
      await expect(verifyCinderBackupSources(scope, reference)).resolves.toEqual({ volume: false, snapshot: false });
    }
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false });
    await expect(verifyCinderBackupSources(scope, sources)).resolves.toEqual({ volume: false, snapshot: false });
    expect(mock.request).not.toHaveBeenCalled();
  });
});

describe("Cinder project backup inventory", () => {
  it("uses the native name filter alongside status and volume and binds it to continuations", async () => {
    const name = "Nightly & archive";
    const rows = Array.from({ length: 21 }, (_, index) => ({ ...backup(index), name, status: "error" }));
    mock.request.mockResolvedValueOnce({ backups: rows });
    const first = await listCinderBackupPage(scope, null, source, "error", ` ${name} `);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.backups).toEqual(rows.slice(0, 20));
    const cursor = first.data.nextCursor;
    expect(cursor).not.toBeNull();
    const path = `/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc&volume_id=${source}&status=error&name=Nightly+%26+archive`;
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({ path }));

    for (const otherName of [null, "Unrelated backup"]) {
      await expect(listCinderBackupPage(scope, cursor, source, "error", otherName)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mock.request).toHaveBeenCalledOnce();
    mock.request.mockResolvedValueOnce({ backups: rows.slice(20) });
    await expect(listCinderBackupPage(scope, cursor, source, "error", name)).resolves.toMatchObject({
      ok: true, data: { backups: rows.slice(20), nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `${path}&marker=${rows[19].id}`,
    }));
  });

  it("accepts collated name equivalents but rejects unrelated and unnamed rows", async () => {
    mock.request.mockResolvedValueOnce({ backups: [{ ...backup(1), name: "Caf\u00e9 DB" }] });
    await expect(listCinderBackupPage(scope, null, null, null, "CAFE DB")).resolves.toMatchObject({ ok: true });
    for (const name of ["Cafe DB latest", null]) {
      mock.request.mockResolvedValueOnce({ backups: [{ ...backup(1), name }] });
      await expect(listCinderBackupPage(scope, null, null, null, "Cafe DB")).resolves.toMatchObject({
        ok: false, error: { code: "invalid-response" },
      });
    }
  });

  it("rejects repeated or overlong names before making a scoped request", async () => {
    for (const name of [["one", "two"], "x".repeat(256)]) {
      await expect(listCinderBackupPage(scope, null, null, null, name)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: "Invalid backup name." },
      });
    }
    expect(mock.guard).not.toHaveBeenCalled();
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("passes the exact status to Cinder and binds both filters across pages", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => ({ ...backup(index), status: "error" }));
    mock.request.mockResolvedValueOnce({ backups: rows });
    const first = await listCinderBackupPage(scope, null, source, "error");
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.backups).toEqual(rows.slice(0, 20));
    const cursor = first.data.nextCursor;
    expect(cursor).not.toBeNull();
    const path = `/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc&volume_id=${source}&status=error`;
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({ path }));

    for (const [volume, status] of [[source, "available"], [null, "error"], [source, null]]) {
      await expect(listCinderBackupPage(scope, cursor, volume, status)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mock.request).toHaveBeenCalledTimes(1);
    mock.request.mockResolvedValueOnce({ backups: rows.slice(20) });
    await expect(listCinderBackupPage(scope, cursor, source, "error")).resolves.toMatchObject({
      ok: true, data: { backups: rows.slice(20), nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `${path}&marker=${rows[19].id}`,
    }));
  });

  it("sends a status filter without a source volume and returns a true empty result", async () => {
    mock.request.mockResolvedValueOnce({ backups: [] });
    await expect(listCinderBackupPage(scope, null, null, "error_deleting")).resolves.toMatchObject({
      ok: true, data: { backups: [], nextCursor: null },
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: "/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc&status=error_deleting",
    }));
  });

  it("rejects a page that includes backups outside the requested status", async () => {
    mock.request.mockResolvedValueOnce({ backups: [backup(1)] });
    await expect(listCinderBackupPage(scope, null, null, "error")).resolves.toMatchObject({
      ok: false, error: { code: "invalid-response" },
    });
  });

  it.each([[""], ["ERROR"], ["error&all_tenants=1"], [["error", "available"]]])(
    "rejects invalid status %j before authorizing or reading",
    async (status) => {
      await expect(listCinderBackupPage(scope, null, null, status)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: "Invalid backup status." },
      });
      expect(mock.guard).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it("requests only project backups and strips debugging and backend fields", async () => {
    const row = backup(1);
    mock.request.mockResolvedValueOnce({
      backups: [
        {
          ...row,
          fail_reason: "backend traceback",
          container: "internal-container",
          encryption_key_id: "secret-reference",
          "os-backup-project-attr:project_id": scope.projectId,
        },
      ],
    });
    const result = await listCinderBackupPage(scope, null);
    expect(result).toMatchObject({
      ok: true,
      data: { backups: [row], nextCursor: null },
    });
    if (!result.ok) throw new Error(result.error.message);
    const returned = result.data.backups[0];
    for (const hidden of [
      "fail_reason",
      "container",
      "encryption_key_id",
      "os-backup-project-attr:project_id",
    ]) {
      expect(returned).not.toHaveProperty(hidden);
    }
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      serviceType: "volumev3",
      serviceName: "cinder",
      apiVersion: "volume 3.65",
      errorMode: "throw",
      regionId: scope.regionId,
      path: "/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc",
    });
  });

  it("supports missing admin-only ownership and an imported backup without a source", async () => {
    mock.request.mockResolvedValueOnce({
      backups: [
        {
          ...backup(1),
          snapshot_id: null,
          size: null,
          volume_id: "00000000-0000-0000-0000-000000000000",
        },
      ],
    });
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: true,
      data: {
        backups: [{ volume_id: null, snapshot_id: null, size: null }],
        nextCursor: null,
      },
    });
  });

  it("publishes only the recognized creation interruption on a failed backup", async () => {
    const interrupted = "incomplete backup reset on manager restart";
    const raw = "private backend error at /var/lib/cinder/fixture";
    mock.request.mockResolvedValueOnce({ backups: [
      { ...backup(1), status: "error", fail_reason: interrupted },
      { ...backup(2), status: "error", fail_reason: `${interrupted}: ${raw}` },
      { ...backup(3), status: "error_deleting", fail_reason: interrupted },
      { ...backup(4), status: "available", fail_reason: interrupted },
      { ...backup(5), status: "error", fail_reason: { detail: raw } },
    ] });
    const result = await listCinderBackupPage(scope, null);
    if (!result.ok) throw new Error(result.error.message);
    const [known, ...other] = result.data.backups;
    expect(known.failureReason).toBe("interrupted-by-service-restart");
    expect(other.every((row) => row.failureReason === undefined)).toBe(true);
    const body = JSON.stringify(result);
    expect(body).not.toContain("fail_reason");
    expect(body).not.toContain(interrupted);
    expect(body).not.toContain(raw);
  });

  it("continues from the last displayed backup, not the lookahead row or a URL supplied by Cinder", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => backup(index));
    mock.request.mockResolvedValueOnce({
      backups: rows,
      backups_links: [
        { rel: "next", href: "https://elsewhere.invalid?all_tenants=1" },
      ],
    });
    const page = await listCinderBackupPage(scope, null);
    if (!page.ok) throw new Error(page.error.message);
    expect(page.data.backups).toHaveLength(20);
    expect(page.data.nextCursor).toMatch(new RegExp(`^${rows[19].id}\\.`));

    mock.request.mockResolvedValueOnce({ backups: [rows[20]] });
    await expect(
      listCinderBackupPage(scope, page.data.nextCursor),
    ).resolves.toMatchObject({
      ok: true,
      data: { backups: [rows[20]], nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc&marker=${rows[19].id}`,
      }),
    );
  });

  it("uses Cinder's native volume filter across pages and binds the cursor to that filter", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => backup(index));
    mock.request.mockResolvedValueOnce({ backups: rows });
    const page = await listCinderBackupPage(scope, null, source.toUpperCase());
    if (!page.ok) throw new Error(page.error.message);
    expect(page.data.backups).toHaveLength(20);
    const filteredPath = `/backups/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc&volume_id=${source}`;
    expect(mock.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: filteredPath }),
    );
    const cursor = page.data.nextCursor;
    expect(cursor).toMatch(new RegExp(`^${rows[19].id}\\.`));

    for (const filter of [otherSource, null]) {
      await expect(
        listCinderBackupPage(scope, cursor, filter),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    const unfilteredCursor = createCinderPageCursor(
      [
        "sunrise-cinder-project-backups-v1",
        scope.regionId,
        normalizeMutationProjectId(scope.projectId),
      ],
      rows[19].id,
    );
    await expect(
      listCinderBackupPage(scope, unfilteredCursor, source),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mock.request).toHaveBeenCalledOnce();

    mock.request.mockResolvedValueOnce({ backups: [rows[20]] });
    await expect(
      listCinderBackupPage(scope, cursor, source),
    ).resolves.toMatchObject({
      ok: true,
      data: { backups: [rows[20]], nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `${filteredPath}&marker=${rows[19].id}`,
      }),
    );
  });

  it.each(["", "00000000-0000-0000-0000-000000000000", [source, otherSource]])(
    "rejects an invalid source volume filter %j before contacting Cinder",
    async (filter) => {
      await expect(
        listCinderBackupPage(scope, null, filter),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mock.guard).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it.each([otherSource, undefined])(
    "rejects a wrong or unreported source volume %j even on the lookahead row",
    async (volume_id) => {
      mock.request.mockResolvedValueOnce({
        backups: [
          ...Array.from({ length: 20 }, (_, index) => backup(index)),
          { ...backup(20), volume_id },
        ],
      });
      await expect(
        listCinderBackupPage(scope, null, source),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid-response" },
      });
      expect(mock.request).toHaveBeenCalledOnce();
    },
  );

  it("can page behind a lower Cinder limit but cannot use the receipt in another project or region", async () => {
    const row = backup(1);
    mock.request.mockResolvedValueOnce({
      backups: [row],
      backups_links: [{ rel: "next" }],
    });
    const page = await listCinderBackupPage(scope, null);
    if (!page.ok) throw new Error(page.error.message);
    const cursor = page.data.nextCursor;
    expect(cursor).toMatch(new RegExp(`^${row.id}\\.`));
    for (const otherScope of [
      { ...scope, projectId: "project-b" },
      { ...scope, regionId: "RegionTwo" },
    ]) {
      mock.guard.mockResolvedValueOnce({
        ok: true,
        context: { scope: otherScope },
      });
      await expect(
        listCinderBackupPage(otherScope, cursor),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    const snapshotCursor = createCinderPageCursor(
      [
        "sunrise-cinder-volume-snapshots-v1",
        scope.regionId,
        normalizeMutationProjectId(scope.projectId),
        source,
      ],
      row.id,
    );
    await expect(
      listCinderBackupPage(scope, snapshotCursor),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mock.request).toHaveBeenCalledOnce();
  });

  it.each([
    undefined,
    "/backups?all_tenants=1",
    `${backup(1).id}.${"a".repeat(43)}`,
  ])(
    "rejects malformed or fabricated cursor %j without contacting Cinder",
    async (cursor) => {
      await expect(listCinderBackupPage(scope, cursor)).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mock.version).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it("rejects switched scopes and disabled Block Storage before requesting backups", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValue(false);
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mock.request).not.toHaveBeenCalled();
  });

  it.each([
    {
      backups: [
        { ...backup(1), "os-backup-project-attr:project_id": "project-b" },
      ],
    },
    { backups: [backup(1), backup(1)] },
    { backups: [], backups_links: [{ rel: "next" }] },
    { backups: Array.from({ length: 22 }, (_, index) => backup(index)) },
    { backups: null },
  ])("fails closed on a malformed or unowned page", async (payload) => {
    mock.request.mockResolvedValueOnce(payload);
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
  });

  it("rejects a page that sends back its own marker", async () => {
    const row = backup(1);
    const cursor = createCinderPageCursor(
      [
        "sunrise-cinder-project-backups-v1",
        scope.regionId,
        normalizeMutationProjectId(scope.projectId),
      ],
      row.id,
    );
    mock.request.mockResolvedValueOnce({ backups: [row] });
    await expect(listCinderBackupPage(scope, cursor)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
  });

  it("keeps empty inventories distinct from permission and connection failures", async () => {
    mock.request
      .mockResolvedValueOnce({ backups: [] })
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"))
      .mockRejectedValueOnce(new OpenStackConnectionError("offline"));
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: true,
      data: { backups: [], nextCursor: null },
    });
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { status: 403 },
    });
    await expect(listCinderBackupPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "network-error", retryable: true },
    });
  });

  it.each([400, 404])("reports a rejected backup continuation (%d) separately from a first-page error", async (status) => {
    mock.request.mockResolvedValueOnce({
      backups: [backup(1)], backups_links: [{ rel: "next" }],
    });
    const first = await listCinderBackupPage(scope, null, source, "available");
    if (!first.ok || !first.data.nextCursor) throw new Error("Missing continuation");
    mock.request.mockRejectedValue(new OpenStackRequestError(status, "Rejected"));
    await expect(listCinderBackupPage(scope, first.data.nextCursor, source, "available")).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found", message: "This backup page is no longer available.", retryable: false },
    });
    await expect(listCinderBackupPage(scope, null, source, "available")).resolves.toMatchObject({
      ok: false, error: { status },
    });
  });
});
