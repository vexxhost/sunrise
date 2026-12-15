import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  discover: vi.fn(),
  request: vi.fn(),
  mutate: vi.fn(),
  serviceEnabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({
  isServiceEnabled: mocks.serviceEnabled,
}));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  discoverBlockStorageCapabilities: mocks.discover,
}));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.mutate }));

import {
  readCinderVolumeMetadata,
  replaceCinderVolumeMetadata,
} from "./cinder-volume-metadata-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const volume = {
  id: "c525a952-1291-4906-8c48-6d3d9d3e2f71",
  status: "in-use",
  "os-vol-tenant-attr:tenant_id": scope.projectId,
};
const etag = "e79ca57c63a9509ccd5766cbcd121c76";
const path = `/volumes/${volume.id}/metadata`;
const input = {
  volumeId: volume.id,
  etag,
  entries: [{ key: "team", value: "  storage  " }],
};
const range = (minimum: string, maximum: string) => ({
  discoveryStatus: "available",
  microversions: { minimum, maximum },
  serviceType: "volume",
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.discover.mockResolvedValue(range("3.0", "3.71"));
  mocks.serviceEnabled.mockReturnValue(true);
  mocks.request.mockResolvedValue({ volume });
  mocks.mutate.mockResolvedValue({ ok: true, data: null, scope });
});

describe("Cinder conditional volume metadata", () => {
  it.each([etag, `"${etag}"`])(
    "reads exact entries with a valid upstream ETag %s",
    async (tag) => {
      mocks.request
        .mockResolvedValueOnce({ volume })
        .mockImplementationOnce(({ parseJson }) =>
          parseJson(
            '{"metadata":{"Team":"  storage  ","empty":"","__proto__":"literal"}}',
            new Headers({ ETag: tag }),
          ),
        );
      await expect(
        readCinderVolumeMetadata(scope, volume.id),
      ).resolves.toMatchObject({
        ok: true,
        data: {
          etag,
          entries: [
            { key: "Team", value: "  storage  " },
            { key: "empty", value: "" },
            { key: "__proto__", value: "literal" },
          ],
        },
      });
      expect(mocks.request).toHaveBeenLastCalledWith(
        expect.objectContaining({
          path,
          apiVersion: "volume 3.15",
          errorMode: "throw",
        }),
      );
    },
  );

  it.each([null, "*", "revision", `W/"${etag}"`, `"${etag}", "${etag}"`])(
    "never opens an editable draft with an unusable ETag %s",
    async (tag) => {
      mocks.request
        .mockResolvedValueOnce({ volume })
        .mockResolvedValueOnce({ body: { metadata: {} }, etag: tag });
      await expect(
        readCinderVolumeMetadata(scope, volume.id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable" },
      });
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    { " legacy ": "must not silently trim" },
    { legacy: { nested: true } },
    Array.from({ length: 1 }, () => "not a metadata map"),
  ])("does not produce a lossy editable draft for %j", async (metadata) => {
    mocks.request
      .mockResolvedValueOnce({ volume })
      .mockResolvedValueOnce({ body: { metadata }, etag });
    await expect(
      readCinderVolumeMetadata(scope, volume.id),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("uses the reviewed ETag and scoped volume on the native replacement request", async () => {
    mocks.discover.mockResolvedValueOnce(range("3.24", "3.71"));
    await expect(
      replaceCinderVolumeMetadata(scope, input),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `/volumes/${volume.id}`,
        apiVersion: "volume 3.24",
      }),
    );
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path,
        scope,
        apiVersion: "volume 3.24",
        headers: { "If-Match": `"${etag}"` },
        body: { metadata: { team: "  storage  " } },
      }),
    );
  });

  it("requires a conditional request even to remove the last metadata entry", async () => {
    await replaceCinderVolumeMetadata(scope, { ...input, entries: [] });
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path,
        headers: { "If-Match": `"${etag}"` },
        body: { metadata: {} },
      }),
    );
  });

  it.each([
    { etag: "*" },
    { etag: `${etag}\r\n` },
    { etag: `W/"${etag}"` },
    { volumeId: "../other" },
    {
      entries: [
        { key: "team", value: "a" },
        { key: " team ", value: "b" },
      ],
    },
  ])(
    "rejects malformed or duplicate draft input before any Cinder request: %j",
    async (patch) => {
      await expect(
        replaceCinderVolumeMetadata(scope, { ...input, ...patch }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    { "os-vol-tenant-attr:tenant_id": "other-project" },
    { "os-vol-tenant-attr:tenant_id": undefined },
    { id: "5daa8bae-7d88-4635-90ca-44e67fb2a62c" },
    { status: "deleting" },
  ])(
    "stops when the live volume is not editable in this project: %j",
    async (patch) => {
      mocks.request.mockResolvedValueOnce({ volume: { ...volume, ...patch } });
      await expect(
        replaceCinderVolumeMetadata(scope, input),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    range("3.0", "3.14"),
    { ...range("3.0", "3.71"), configuredMicroversionMaximum: "3.14" },
    { discoveryStatus: "unavailable", serviceType: "volume" },
  ])(
    "never uses an unconditional fallback for unsupported or unverified capabilities: %j",
    async (capability) => {
      mocks.discover.mockResolvedValueOnce(capability);
      await expect(
        replaceCinderVolumeMetadata(scope, input),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable" },
      });
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.mutate).not.toHaveBeenCalled();
    },
  );

  it("retains a stale version failure without retrying the write", async () => {
    const conflict = {
      ok: false,
      error: { code: "conflict", status: 412 },
      scope,
    };
    mocks.mutate.mockResolvedValueOnce(conflict);
    await expect(replaceCinderVolumeMetadata(scope, input)).resolves.toEqual(
      conflict,
    );
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  it("does not load metadata after a denied volume read", async () => {
    mocks.request.mockRejectedValueOnce(
      new OpenStackRequestError(403, "Forbidden"),
    );
    await expect(
      readCinderVolumeMetadata(scope, volume.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
