import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));

import { createCinderPageCursor } from "./cinder-page-cursor.server";
import { listCinderMessagePage } from "./cinder-message-read-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const resource = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const request = "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3";
const prefix =
  "/messages?project_id=project-a&limit=21&sort=created_at%3Adesc%2Cid%3Adesc";
const row = (index: number) => ({
  id: `529095ed-24c9-44f3-b2a7-c4d57d${String(index).padStart(6, "0")}`,
  request_id: request,
  resource_uuid: resource,
  user_message: "Storage request failed",
  created_at: "2026-12-17T10:00:00Z",
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv(
    "SUNRISE_SESSION_SECRET",
    "test-cinder-message-cursor-signature-secret",
  );
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe("Cinder project message inventory", () => {
  it("uses the active project, retains older messages, and only returns display fields", async () => {
    mock.request.mockResolvedValueOnce({
      messages: [
        {
          ...row(1),
          created_at: "2026-08-01T10:00:00Z",
          project_id: scope.projectId,
          traceback: "private details",
          links: [{ href: "https://internal.invalid" }],
        },
      ],
    });
    const read = await listCinderMessagePage(scope, null, null);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.data).toEqual({
      messages: [{ ...row(1), created_at: "2026-08-01T10:00:00Z" }],
      nextCursor: null,
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "volumev3",
      serviceName: "cinder",
      apiVersion: "volume 3.5",
      path: prefix,
      errorMode: "throw",
    });
  });

  it.each([
    [` ${request.toUpperCase()} `, "request_id", request],
    [resource, "resource_uuid", resource],
  ])("applies the exact native filter for %s", async (search, field, value) => {
    mock.request.mockResolvedValueOnce({ messages: [row(1)] });
    await expect(
      listCinderMessagePage(scope, search, null),
    ).resolves.toMatchObject({
      ok: true,
      data: { messages: [row(1)], nextCursor: null },
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: `${prefix}&${field}=${value}` }),
    );
  });

  it("combines a native resource type with exact ID search across pages", async () => {
    const type = "VOLUME_BACKUP";
    const rows = Array.from({ length: 21 }, (_, index) => ({ ...row(index + 1), resource_type: type }));
    mock.request.mockResolvedValueOnce({ messages: rows });
    const first = await listCinderMessagePage(scope, resource, null, type);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.messages).toEqual(rows.slice(0, 20));
    const cursor = first.data.nextCursor;
    expect(cursor).not.toBeNull();
    const path = `${prefix}&resource_uuid=${resource}&resource_type=${type}`;
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({ path }));

    for (const [otherId, otherType] of [[resource, "VOLUME"], [resource, null], [null, type]]) {
      await expect(listCinderMessagePage(scope, otherId, cursor, otherType)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mock.request).toHaveBeenCalledOnce();
    mock.request.mockResolvedValueOnce({ messages: rows.slice(20) });
    await expect(listCinderMessagePage(scope, resource, cursor, type)).resolves.toMatchObject({
      ok: true, data: { messages: rows.slice(20), nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: `${path}&marker=${rows[19].id}`,
    }));
  });

  it("uses a type filter without an ID, and rejects an unfiltered response", async () => {
    mock.request.mockResolvedValueOnce({ messages: [{ ...row(1), resource_type: "VOLUME_SNAPSHOT" }] });
    await expect(listCinderMessagePage(scope, null, null, "VOLUME_BACKUP")).resolves.toMatchObject({
      ok: false, error: { code: "invalid-response" },
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `${prefix}&resource_type=VOLUME_BACKUP`,
    }));
  });

  it.each([["volume"], ["VOLUME&project_id=other"], [["VOLUME", "VOLUME_SNAPSHOT"]]])(
    "rejects invalid resource type %j before authorizing or reading",
    async (resourceType) => {
      await expect(listCinderMessagePage(scope, null, null, resourceType)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed", message: "Invalid Block Storage resource type." },
      });
      expect(mock.guard).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it.each([
    "req-bad",
    "name",
    [request, resource],
    { field: "project_id", value: "project-b" },
  ])(
    "rejects a malformed or repeated search without contacting Cinder",
    async (search) => {
      await expect(
        listCinderMessagePage(scope, search, null),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mock.guard).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it("keeps the active search on every page and does not follow a Cinder link", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => row(index + 1));
    mock.request.mockResolvedValueOnce({
      messages: rows,
      messages_links: [
        { rel: "next", href: "https://unrelated.invalid?project_id=wrong" },
      ],
    });
    const first = await listCinderMessagePage(scope, request, null);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.messages).toHaveLength(20);
    const cursor = first.data.nextCursor;
    expect(cursor?.split(".")[0]).toBe(rows[19].id);
    for (const otherSearch of [resource, null]) {
      await expect(
        listCinderMessagePage(scope, otherSearch, cursor),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    expect(mock.request).toHaveBeenCalledOnce();
    mock.request.mockResolvedValueOnce({ messages: [rows[20]] });
    await expect(
      listCinderMessagePage(scope, request, cursor),
    ).resolves.toMatchObject({
      ok: true,
      data: { messages: [rows[20]], nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `${prefix}&request_id=${request}&marker=${rows[19].id}`,
      }),
    );
  });

  it("pages when Cinder advertises a next page below the requested limit", async () => {
    mock.request.mockResolvedValueOnce({
      messages: [row(1)],
      messages_links: [{ rel: "next" }],
    });
    const first = await listCinderMessagePage(scope, null, null);
    if (!first.ok) throw new Error(first.error.message);
    expect(first.data.nextCursor?.split(".")[0]).toBe(row(1).id);
  });

  it("rejects cursors from another project, region, or inventory", async () => {
    const binding = [
      "sunrise-cinder-project-messages-v1",
      scope.regionId,
      normalizeMutationProjectId(scope.projectId),
    ];
    const cursor = createCinderPageCursor(binding, row(1).id);
    const backupCursor = createCinderPageCursor(
      ["sunrise-cinder-project-backups-v1", ...binding.slice(1)],
      row(1).id,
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
        listCinderMessagePage(otherScope, null, cursor),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    await expect(
      listCinderMessagePage(scope, null, backupCursor),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mock.request).not.toHaveBeenCalled();
  });

  it.each([
    [null, { messages: [{ ...row(1), project_id: "project-b" }] }],
    [null, { messages: [{ ...row(1), id: "invalid" }] }],
    [null, { messages: [row(1), row(1)] }],
    [null, { messages: [], messages_links: [{ rel: "next" }] }],
    [
      request,
      {
        messages: Array.from({ length: 21 }, (_, index) =>
          index < 20 ? row(index + 1) : { ...row(21), request_id: null },
        ),
      },
    ],
    [resource, { messages: [{ ...row(1), resource_uuid: row(1).id }] }],
  ])(
    "rejects malformed, mismatched and foreign rows rather than broadening the page",
    async (search, payload) => {
      mock.request.mockResolvedValueOnce(payload);
      await expect(
        listCinderMessagePage(scope, search, null),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid-response" },
      });
    },
  );

  it("detects an expired continuation without reopening the full project inventory", async () => {
    mock.request.mockResolvedValueOnce({
      messages: [row(1)],
      messages_links: [{ rel: "next" }],
    });
    const first = await listCinderMessagePage(scope, null, null);
    if (!first.ok) throw new Error(first.error.message);
    mock.request.mockRejectedValueOnce(
      new OpenStackRequestError(404, "Not Found"),
    );
    await expect(
      listCinderMessagePage(scope, null, first.data.nextCursor),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "not-found",
        message: expect.stringContaining("previous page"),
      },
    });
    expect(mock.request).toHaveBeenCalledTimes(2);
  });

  it("honors context and service gates without sending a request", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(
      listCinderMessagePage(scope, null, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValue(false);
    await expect(
      listCinderMessagePage(scope, null, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mock.request).not.toHaveBeenCalled();
  });
});
