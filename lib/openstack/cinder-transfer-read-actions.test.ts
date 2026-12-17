import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
  discover: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));
vi.mock("./capabilities-server", () => ({
  discoverBlockStorageCapabilities: mock.discover,
}));

import { createCinderPageCursor } from "./cinder-page-cursor.server";
import { listCinderTransferPage } from "./cinder-transfer-read-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const supported = {
  discoveryStatus: "available",
  microversions: { minimum: "3.0", maximum: "3.71" },
};
const row = (index: number) => ({
  id: `529095ed-24c9-44f3-b2a7-c4d57d${String(index).padStart(6, "0")}`,
  volume_id: "2de94315-4fb9-4c3b-ba79-a397035fe142",
  name: "Database handoff",
  created_at: "2026-12-17T10:00:00Z",
  no_snapshots: false,
  source_project_id: scope.projectId,
  destination_project_id: null,
  accepted: false,
});
const firstPath =
  "/volume-transfers/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv(
    "SUNRISE_SESSION_SECRET",
    "test-cinder-transfer-cursor-signature-secret",
  );
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.discover.mockResolvedValue(supported);
  mock.enabled.mockReturnValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe("Cinder project transfer inventory", () => {
  it("requests only project transfers and returns only safe display fields", async () => {
    mock.request.mockResolvedValueOnce({
      transfers: [
        {
          ...row(1),
          auth_key: "test-secret-key",
          crypt_hash: "test-secret-hash",
          links: [{ href: "http://internal.invalid/transfer/1" }],
        },
        {
          ...row(2),
          source_project_id: null,
          accepted: null,
          no_snapshots: null,
        },
      ],
    });
    const result = await listCinderTransferPage(scope, null);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data).toEqual({
      transfers: [row(1), row(2)].map(
        ({ id, volume_id, name, created_at }, index) => ({
          id,
          volume_id,
          name,
          created_at,
          no_snapshots: index === 1 ? null : false,
        }),
      ),
      nextCursor: null,
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "volumev3",
      serviceName: "cinder",
      apiVersion: "volume 3.59",
      path: firstPath,
      errorMode: "throw",
    });
  });

  it("negotiates the regional minimum when it is newer than transfer pagination", async () => {
    mock.discover.mockResolvedValueOnce({
      ...supported,
      microversions: { minimum: "3.60", maximum: "3.71" },
    });
    mock.request.mockResolvedValueOnce({ transfers: [] });
    await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
      ok: true,
      data: { transfers: [], nextCursor: null },
    });
    expect(mock.request).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "volume 3.60" }),
    );
  });

  it.each([
    [
      { ...supported, microversions: { minimum: "3.0", maximum: "3.58" } },
      false,
    ],
    [{ ...supported, configuredMicroversionMaximum: "3.58" }, false],
    [{ discoveryStatus: "unavailable" }, true],
  ])(
    "does not list transfers if bounded pagination is not supported or confirmed",
    async (capability, retryable) => {
      mock.discover.mockResolvedValueOnce(capability);
      await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable", retryable },
      });
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it("pages from the last displayed ID, never a lookahead row or a URL supplied by Cinder", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => row(index + 1));
    mock.request.mockResolvedValueOnce({ transfers: rows });
    const first = await listCinderTransferPage(scope, null);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.transfers).toHaveLength(20);
    const cursor = first.data.nextCursor;
    expect(cursor?.split(".")[0]).toBe(rows[19].id);
    mock.request.mockResolvedValueOnce({ transfers: [rows[20]] });
    await expect(listCinderTransferPage(scope, cursor)).resolves.toMatchObject({
      ok: true,
      data: { transfers: [{ id: rows[20].id }], nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${firstPath}&marker=${rows[19].id}` }),
    );

    mock.request.mockResolvedValueOnce({
      transfers: [rows[0]],
      transfers_links: [
        { rel: "next", href: "https://internal.invalid?all_tenants=1" },
      ],
    });
    const clamped = await listCinderTransferPage(scope, null);
    if (!clamped.ok) throw new Error(clamped.error.message);
    expect(clamped.data.nextCursor?.split(".")[0]).toBe(rows[0].id);
  });

  it("rejects cross-project, cross-region, and cross-inventory cursors before discovery", async () => {
    const marker = row(1).id;
    const cursor = createCinderPageCursor(
      [
        "sunrise-cinder-project-volume-transfers-v1",
        scope.regionId,
        normalizeMutationProjectId(scope.projectId),
      ],
      marker,
    );
    for (const otherScope of [
      { ...scope, projectId: "project-b" },
      { ...scope, regionId: "RegionTwo" },
    ]) {
      mock.guard.mockResolvedValueOnce({
        ok: true,
        context: { scope: otherScope },
      });
      await expect(
        listCinderTransferPage(otherScope, cursor),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }

    const backupCursor = createCinderPageCursor(
      [
        "sunrise-cinder-project-backups-v1",
        scope.regionId,
        normalizeMutationProjectId(scope.projectId),
      ],
      marker,
    );
    for (const value of [
      backupCursor,
      marker,
      "/volume-transfers?all_tenants=1",
    ]) {
      await expect(listCinderTransferPage(scope, value)).resolves.toMatchObject(
        {
          ok: false,
          error: { code: "validation-failed" },
        },
      );
    }
    expect(mock.discover).not.toHaveBeenCalled();
    expect(mock.request).not.toHaveBeenCalled();
  });

  it.each([
    { transfers: [{ ...row(1), accepted: true }] },
    { transfers: [{ ...row(1), destination_project_id: "project-b" }] },
    { transfers: [{ ...row(1), source_project_id: undefined }] },
    { transfers: [row(1), row(1)] },
    { transfers: [], transfers_links: [{ rel: "next" }] },
    { transfers: Array.from({ length: 22 }, (_, index) => row(index + 1)) },
    {
      transfers: [
        ...Array.from({ length: 20 }, (_, index) => row(index + 1)),
        { ...row(21), source_project_id: "project-b" },
      ],
    },
  ])(
    "rejects invalid, accepted, duplicate or unowned data even past the visible page",
    async (response) => {
      mock.request.mockResolvedValueOnce(response);
      await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid-response" },
      });
    },
  );

  it("keeps decisions to deny or disable access ahead of discovery", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValue(false);
    await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mock.discover).not.toHaveBeenCalled();
  });

  it.each([
    [new OpenStackRequestError(403, "Forbidden"), "permission-denied"],
    [new OpenStackRequestError(404, "Not Found"), "service-unavailable"],
    [new OpenStackRequestError(406, "Not Acceptable"), "service-unavailable"],
    [new OpenStackConnectionError(new Error("synthetic")), "network-error"],
  ])(
    "never treats a denied or unreachable endpoint as an empty inventory",
    async (error, code) => {
      mock.request.mockRejectedValueOnce(error);
      await expect(listCinderTransferPage(scope, null)).resolves.toMatchObject({
        ok: false,
        error: { code },
      });
      expect(mock.request).toHaveBeenCalledOnce();
    },
  );
});
