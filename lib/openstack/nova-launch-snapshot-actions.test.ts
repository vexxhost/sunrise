import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
}));

import {
  getNovaBootSnapshotAction,
  listNovaBootSnapshotCandidates,
} from "./nova-launch-snapshot-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const snapshotId = "529095ed-24c9-44f3-b2a7-c4d57d029da1";
const volumeId = "2de94315-4fb9-4c3b-ba79-a397035fe142";
const snapshot = {
  id: snapshotId,
  volume_id: volumeId,
  status: "available",
  name: "root snapshot",
  size: 12,
  "os-extended-snapshot-attributes:project_id": scope.projectId,
};
const volume = { id: volumeId, bootable: "true", volume_type: "standard" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
});

describe("checking a Nova snapshot boot source", () => {
  it("returns the live snapshot size and inherited volume type after both scoped reads", async () => {
    mocks.request
      .mockResolvedValueOnce({ snapshot })
      .mockResolvedValueOnce({ volume });
    await expect(
      getNovaBootSnapshotAction(scope, snapshotId),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        id: snapshotId,
        name: snapshot.name,
        size: 12,
        volumeType: "standard",
      },
    });
    expect(mocks.request).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        serviceType: "volumev3",
        regionId: scope.regionId,
        path: `/snapshots/${snapshotId}`,
      }),
    );
    expect(mocks.request).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        serviceType: "volumev3",
        regionId: scope.regionId,
        path: `/volumes/${volumeId}`,
      }),
    );
  });

  it.each([
    [{ status: "deleting" }, "conflict"],
    [{ id: volumeId }, "permission-denied"],
    [
      { "os-extended-snapshot-attributes:project_id": "another-project" },
      "permission-denied",
    ],
    [{ size: 0 }, "invalid-response"],
  ])(
    "rejects an unsafe snapshot response %j before reading the volume",
    async (fields, code) => {
      mocks.request.mockResolvedValue({ snapshot: { ...snapshot, ...fields } });
      await expect(
        getNovaBootSnapshotAction(scope, snapshotId),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [{ bootable: "false" }, "conflict"],
    [{ id: snapshotId }, "permission-denied"],
    [
      { "os-vol-tenant-attr:tenant_id": "another-project" },
      "permission-denied",
    ],
  ])("rejects unsafe source volume %j", async (fields, code) => {
    mocks.request
      .mockResolvedValueOnce({ snapshot })
      .mockResolvedValueOnce({ volume: { ...volume, ...fields } });
    await expect(
      getNovaBootSnapshotAction(scope, snapshotId),
    ).resolves.toMatchObject({ ok: false, error: { code } });
  });

  it("does not contact Cinder on a changed scope or disabled service", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(
      getNovaBootSnapshotAction(scope, snapshotId),
    ).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mocks.enabled.mockReturnValue(false);
    await expect(
      getNovaBootSnapshotAction(scope, snapshotId),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("paging snapshot candidates", () => {
  it("uses the last returned page row, never a cloud-supplied URL, as its next marker", async () => {
    mocks.request.mockResolvedValue({
      snapshots: [snapshot, { ...snapshot, id: volumeId, status: "creating" }],
      snapshots_links: [{ rel: "next", href: "https://cinder.test/opaque" }],
    });
    await expect(
      listNovaBootSnapshotCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: true,
      data: { snapshots: [{ id: snapshotId }], nextMarker: volumeId },
    });
    await listNovaBootSnapshotCandidates(scope, volumeId);
    expect(
      mocks.request.mock.calls.map(([request]) =>
        new URL(request.path, "https://cinder.test").searchParams.get("marker"),
      ),
    ).toEqual([null, volumeId]);
    expect(
      mocks.request.mock.calls.every(([request]) =>
        request.path.startsWith("/snapshots/detail?status=available&limit=21"),
      ),
    ).toBe(true);
  });

  it("distinguishes a forbidden catalog read from an empty page", async () => {
    mocks.request.mockRejectedValue(
      new OpenStackRequestError(403, "Forbidden"),
    );
    await expect(
      listNovaBootSnapshotCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
  });
});
