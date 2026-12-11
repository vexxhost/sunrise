import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  endpoint: vi.fn(),
  policy: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.session,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.policy }));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.endpoint,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.read,
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.write,
}));

import {
  getDesignateZoneExport,
  getDesignateZoneExportFile,
  getDesignateZoneExportStatus,
  prepareDesignateZoneExport,
} from "./designate-export-server";

const scope = { projectId: "test-project", regionId: "RegionOne" };
const zoneId = "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
const exportId = "8ec17fe1-d1f9-41b4-aa98-4eeb4c27b720";
const unrelated = "2150b1bf-dee2-4221-9d85-11f7886fb15f";
const endpoint = "https://designate.example.test/prefix/v2/";
const zone = {
  id: zoneId,
  name: "example.test.",
  project_id: scope.projectId,
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
};
const task = {
  id: exportId,
  zone_id: zoneId,
  project_id: scope.projectId,
  status: "COMPLETE",
  location: `designate://v2/zones/tasks/exports/${exportId}/export`,
};
const sample = "$ORIGIN example.test.\n$TTL 3600\nwww IN A 192.0.2.10\n";

function getFile() {
  return getDesignateZoneExportFile(
    scope,
    zoneId,
    exportId,
    new AbortController().signal,
  );
}

describe("Designate zone export", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "project-token",
    });
    mocks.policy.mockReturnValue(defaultServicePolicy);
    mocks.endpoint.mockResolvedValue(endpoint);
    vi.stubGlobal("fetch", mocks.fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("requests a new export without a body when no usable project and zone task exists", async () => {
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce({
      exports: [
        { ...task, zone_id: unrelated },
        { ...task, project_id: "another-project" },
        { ...task, status: "ERROR" },
      ],
    });
    await prepareDesignateZoneExport(scope, zoneId);
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/zones/tasks/exports?zone_id=${zoneId}&sort_key=created_at&sort_dir=desc&limit=100`,
      }),
    );
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        endpointOverride: endpoint,
        method: "POST",
        path: `/zones/${zoneId}/tasks/export`,
        scope,
      }),
    );
    const [request] = mocks.write.mock.calls[0];
    expect(request).not.toHaveProperty("body");
    expect(
      request.transform({ ...task, status: "PENDING", location: null }),
    ).toEqual({ id: exportId, state: "pending", created: true });
    expect(() => request.transform({ ...task, zone_id: unrelated })).toThrow();
    expect(() =>
      request.transform({ ...task, project_id: "another-project" }),
    ).toThrow();
  });

  it.each([
    ["COMPLETE", "ready"],
    ["PENDING", "pending"],
  ] as const)("reuses an existing %s task", async (status, state) => {
    mocks.read
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ exports: [{ ...task, status }] });
    await expect(
      prepareDesignateZoneExport(scope, zoneId),
    ).resolves.toMatchObject({
      ok: true,
      data: { id: exportId, state, created: false },
    });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...zone, project_id: "another-project" }, "not-found"],
    [{ ...zone, status: "PENDING", action: "DELETE" }, "conflict"],
  ] as const)(
    "does not prepare an export for an ineligible zone",
    async (returned, code) => {
      mocks.read.mockResolvedValueOnce(returned);
      await expect(
        prepareDesignateZoneExport(scope, zoneId),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.read).toHaveBeenCalledOnce();
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["PENDING", null, "pending"],
    ["COMPLETE", task.location, "succeeded"],
    ["COMPLETE", null, "unverified"],
    ["COMPLETE", "https://another-storage.example.test/zone", "unverified"],
    ["ERROR", null, "failed"],
    ["FUTURE_STATUS", null, "unverified"],
  ] as const)("observes %s without fetching a file", async (status, location, outcome) => {
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce({ ...task, status, location });
    await expect(getDesignateZoneExportStatus(scope, zoneId, exportId)).resolves.toMatchObject({
      ok: true,
      data: outcome,
    });
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `/zones/tasks/exports/${exportId}` }),
    );
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not check export progress against the wrong project or zone", async () => {
    await expect(getDesignateZoneExportStatus({ ...scope, projectId: "stale" }, zoneId, exportId))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce({ ...task, zone_id: unrelated });
    await expect(getDesignateZoneExportStatus(scope, zoneId, exportId)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found", retryable: false },
    });
  });

  it("does not prepare an export after a scope switch", async () => {
    mocks.session.mockResolvedValue({
      ...scope,
      projectId: "other",
      keystoneProjectToken: "project-token",
    });
    await expect(
      prepareDesignateZoneExport(scope, zoneId),
    ).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([
    { ...task, id: unrelated },
    { ...task, zone_id: unrelated },
    { ...task, zone_id: null },
    { ...task, project_id: "another-project" },
  ])(
    "rejects mismatched task identity before status or file access",
    async (returned) => {
      mocks.read
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(returned)
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(returned);
      await expect(
        getDesignateZoneExport(scope, zoneId, exportId),
      ).rejects.toMatchObject({ status: 404 });
      await expect(getFile()).rejects.toMatchObject({ status: 404 });
      expect(mocks.fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["PENDING", null, "pending"],
    ["COMPLETE", "https://another-storage.example.test/zone", "unsupported"],
  ] as const)(
    "reports %s status but does not request the file from unready or unsupported exports",
    async (status, location, state) => {
      const returned = { ...task, status, location };
      mocks.read
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(returned)
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(returned);
      await expect(
        getDesignateZoneExport(scope, zoneId, exportId),
      ).resolves.toEqual({ id: exportId, state });
      await expect(getFile()).rejects.toMatchObject({ status: 409 });
      expect(mocks.fetch).not.toHaveBeenCalled();
    },
  );

  it("streams only text/dns from the scoped catalog path and ignores payload links", async () => {
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce({
      ...task,
      links: { export: "https://another-storage.example.test/zone" },
    });
    mocks.fetch.mockResolvedValueOnce(
      new Response(sample, {
        headers: { "Content-Type": "text/dns; charset=UTF-8" },
      }),
    );
    const { body, filename } = await getFile();
    expect(filename).toBe("example.test.zone");
    await expect(new Response(body).text()).resolves.toBe(sample);
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(
      `${endpoint}zones/tasks/exports/${exportId}/export`,
      expect.objectContaining({
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "text/dns", "X-Auth-Token": "project-token" },
      }),
    );
  });

  it("rejects a successful non-DNS response instead of serving it as a file", async () => {
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce(task);
    mocks.fetch.mockResolvedValueOnce(
      new Response("<html></html>", {
        headers: { "Content-Type": "text/html" },
      }),
    );
    await expect(getFile()).rejects.toThrow("invalid zone file response");
  });
});
