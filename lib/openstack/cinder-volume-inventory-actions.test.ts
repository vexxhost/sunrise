import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCinderVolumeAttachmentChoice, listCinderVolumePage } from "./cinder-volume-inventory-actions";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: () => ({ disabledServices: [], disabledServicesByRegion: {} }),
}));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));

const scope = { projectId: "project-a", regionId: "RegionOne" };
const prefix = "/volumes/detail?limit=21&sort=created_at%3Adesc%2Cid%3Adesc";
const row = (index: number) => ({
  id: `529095ed-24c9-44f3-b2a7-c4d57d${String(index).padStart(6, "0")}`,
  name: "DB & archive",
  status: "available",
  size: 12,
  volume_type: "default",
  attachments: [],
  "os-vol-tenant-attr:tenant_id": scope.projectId,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUNRISE_SESSION_SECRET", "test-cinder-volume-inventory-cursor-signature-secret");
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
});
afterEach(() => vi.unstubAllEnvs());

describe("Cinder project volume inventory", () => {
  it("looks up one eligible candidate identity without walking pages", async () => {
    const volume = row(1);
    await expect(getCinderVolumeAttachmentChoice(scope, "../detail")).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.request.mockResolvedValueOnce({ volume });
    const result = await getCinderVolumeAttachmentChoice(scope, volume.id.toUpperCase());
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.nextCursor).toBeNull();
    expect(result.data.volumes[0]).toMatchObject({ id: volume.id, name: volume.name });
    expect(result.data.volumes[0]).not.toHaveProperty("os-vol-tenant-attr:tenant_id");
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      regionId: scope.regionId, path: "/volumes/" + volume.id,
    }));

    for (const unrelated of [
      { ...volume, "os-vol-tenant-attr:tenant_id": "project-b" },
      { ...volume, "os-vol-tenant-attr:tenant_id": undefined },
      row(2),
    ]) {
      mock.request.mockResolvedValueOnce({ volume: unrelated });
      await expect(getCinderVolumeAttachmentChoice(scope, volume.id)).resolves.toMatchObject({
        ok: true, data: { volumes: [], nextCursor: null },
      });
    }
    for (const status of [403, 404]) {
      mock.request.mockRejectedValueOnce(new OpenStackRequestError(status, ""));
      await expect(getCinderVolumeAttachmentChoice(scope, volume.id)).resolves.toMatchObject({
        ok: true, data: { volumes: [], nextCursor: null },
      });
    }
    mock.request.mockRejectedValueOnce(new OpenStackRequestError(503, ""));
    await expect(getCinderVolumeAttachmentChoice(scope, volume.id)).resolves.toMatchObject({
      ok: false, error: { retryable: true },
    });
  });

  it("uses a bounded project read and returns only display and action fields", async () => {
    mock.request.mockResolvedValue({
      volumes: [{
        ...row(1),
        attachments: [{ server_id: "instance-a", attachment_id: "attachment-a", device: "/dev/vdb", host_name: "internal" }],
        encryption_key_id: "secret-reference",
        "os-vol-host-attr:host": "internal",
      }],
    });
    const result = await listCinderVolumePage(scope, null);
    if (!result.ok) throw new Error(result.error.message);
    const [volume] = result.data.volumes;
    expect(volume.attachments).toEqual([{ server_id: "instance-a", attachment_id: "attachment-a", device: "/dev/vdb" }]);
    expect(volume).not.toHaveProperty("encryption_key_id");
    expect(volume).not.toHaveProperty("os-vol-host-attr:host");
    expect(volume).not.toHaveProperty("os-vol-tenant-attr:tenant_id");
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId, serviceType: "volumev3", serviceName: "cinder",
      apiVersion: "volume 3.0", errorMode: "throw", path: prefix,
    });
  });

  it("signs continuations for both filters and uses the last visible row", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => row(index + 1));
    const filters = { status: "available", name: "DB & archive" };
    const path = `${prefix}&status=available&name=DB+%26+archive`;
    mock.request.mockResolvedValueOnce({
      volumes: rows, volumes_links: [{ rel: "next", href: "https://ignored.invalid?all_tenants=true" }],
    });
    const first = await listCinderVolumePage(scope, null, filters);
    if (!first.ok) throw new Error(first.error.message);
    const cursor = first.data.nextCursor;
    expect(first.data.volumes).toHaveLength(20);
    expect(cursor?.split(".")[0]).toBe(rows[19].id);
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({ path }));

    for (const other of [{ ...filters, status: null }, { ...filters, name: "Other disk" }]) {
      await expect(listCinderVolumePage(scope, cursor, other)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    mock.guard.mockResolvedValueOnce({ ok: true, context: { scope: { ...scope, regionId: "RegionTwo" } } });
    await expect(listCinderVolumePage(scope, cursor, filters)).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    expect(mock.request).toHaveBeenCalledOnce();
    mock.request.mockResolvedValueOnce({ volumes: rows.slice(20) });
    await expect(listCinderVolumePage(scope, cursor, filters)).resolves.toMatchObject({
      ok: true, data: { volumes: [{ id: rows[20].id }], nextCursor: null },
    });
    expect(mock.request).toHaveBeenLastCalledWith(expect.objectContaining({ path: `${path}&marker=${rows[19].id}` }));
  });

  it("rejects foreign, duplicate, malformed and misfiltered rows", async () => {
    for (const volumes of [
      [{ ...row(1), "os-vol-tenant-attr:tenant_id": "project-b" }],
      [row(1), row(1)],
      [{ ...row(1), attachments: null }],
      [{ ...row(1), status: "error" }],
      [{ ...row(1), name: "Unrelated disk" }],
    ]) {
      mock.request.mockResolvedValueOnce({ volumes });
      await expect(listCinderVolumePage(scope, null, { name: "DB & archive", status: "available" })).resolves.toMatchObject({
        ok: false, error: { code: "invalid-response" },
      });
    }
  });

  it("rejects repeated or unknown filters before starting a scoped read", async () => {
    for (const filters of [{ name: ["one", "two"] }, { status: "unexpected" }]) {
      await expect(listCinderVolumePage(scope, null, filters)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mock.guard).not.toHaveBeenCalled();
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("reports an expired continuation separately from an empty project", async () => {
    mock.request
      .mockResolvedValueOnce({ volumes: [row(1)], volumes_links: [{ rel: "next" }] })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "marker not found"))
      .mockResolvedValueOnce({ volumes: [] });
    const first = await listCinderVolumePage(scope, null);
    if (!first.ok) throw new Error(first.error.message);
    await expect(listCinderVolumePage(scope, first.data.nextCursor)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", message: "This volume page is no longer available." },
    });
    await expect(listCinderVolumePage(scope, null)).resolves.toMatchObject({
      ok: true, data: { volumes: [], nextCursor: null },
    });
  });
});
