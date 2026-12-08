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
  getNovaBootVolumeAction,
  listNovaBootVolumeCandidates,
} from "./nova-launch-volume-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const idFor = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const volume = {
  id: idFor(1),
  status: "available",
  name: "root",
  size: 2,
  bootable: "True",
  attachments: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
});

describe("checking a Nova boot volume", () => {
  it("uses a scoped Cinder detail read and accepts the member response without an owner field", async () => {
    mocks.request.mockResolvedValue({ volume });
    await expect(
      getNovaBootVolumeAction(scope, volume.id),
    ).resolves.toMatchObject({
      ok: true,
      data: { id: volume.id, name: "root", size: 2 },
    });
    expect(mocks.guard).toHaveBeenCalledWith(scope);
    expect(mocks.request).toHaveBeenCalledWith({
      regionId: "RegionOne",
      serviceType: "volumev3",
      serviceName: "cinder",
      apiVersion: "volume 3.0",
      path: `/volumes/${volume.id}`,
      errorMode: "throw",
    });
  });

  it.each([
    [{ status: "in-use" }, "conflict"],
    [{ attachments: [{ server_id: idFor(3) }] }, "conflict"],
    [{ bootable: false }, "conflict"],
    [{ attachments: undefined }, "invalid-response"],
    [{ id: idFor(2) }, "permission-denied"],
    [{ "os-vol-tenant-attr:tenant_id": "project-b" }, "permission-denied"],
  ])("rejects unsafe source volume data %j", async (fields, code) => {
    mocks.request.mockResolvedValue({ volume: { ...volume, ...fields } });
    await expect(
      getNovaBootVolumeAction(scope, volume.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code },
    });
  });

  it("reports a deleted volume as not found", async () => {
    mocks.request.mockRejectedValue(
      new OpenStackRequestError(404, "Not Found"),
    );
    await expect(
      getNovaBootVolumeAction(scope, volume.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
  });

  it("does not reach Cinder with invalid input, changed context, or a disabled service", async () => {
    for (const result of [
      await getNovaBootVolumeAction(scope, "../volumes"),
      await listNovaBootVolumeCandidates(scope, "incorrect marker"),
    ]) {
      expect(result).toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(
      getNovaBootVolumeAction(scope, volume.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mocks.enabled.mockReturnValue(false);
    await expect(
      listNovaBootVolumeCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("paging bootable volumes", () => {
  it("advances past an empty filtered page without skipping the lookahead volume", async () => {
    const firstPage = Array.from({ length: 20 }, (_, i) => ({
      ...volume,
      id: idFor(i + 1),
      bootable: false,
    }));
    const nextVolume = { ...volume, id: idFor(21) };
    mocks.request
      .mockResolvedValueOnce({ volumes: [...firstPage, nextVolume] })
      .mockResolvedValueOnce({ volumes: [nextVolume] });
    await expect(
      listNovaBootVolumeCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: true,
      data: { volumes: [], nextMarker: idFor(20) },
    });
    await expect(
      listNovaBootVolumeCandidates(scope, idFor(20)),
    ).resolves.toMatchObject({
      ok: true,
      data: { volumes: [{ id: idFor(21), size: 2 }], nextMarker: null },
    });
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/volumes/detail?status=available&limit=21&sort=created_at%3Adesc%2Cid%3Adesc&marker=${idFor(20)}`,
      }),
    );
  });

  it("honors Cinder's page limit without following the supplied URL", async () => {
    const foreign = {
      ...volume,
      id: idFor(2),
      "os-vol-tenant-attr:tenant_id": "project-b",
    };
    mocks.request.mockResolvedValue({
      volumes: [volume, foreign],
      volumes_links: [{ rel: "next", href: "https://cinder.test/opaque" }],
    });
    await expect(
      listNovaBootVolumeCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: true,
      data: { volumes: [{ id: volume.id, size: 2 }], nextMarker: foreign.id },
    });
  });

  it("reports a non-advancing marker and upstream errors instead of showing an empty list", async () => {
    mocks.request
      .mockResolvedValueOnce({
        volumes: [volume],
        volumes_links: [{ rel: "next" }],
      })
      .mockRejectedValueOnce(
        new OpenStackRequestError(500, "Internal Server Error"),
      );
    await expect(
      listNovaBootVolumeCandidates(scope, volume.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
    await expect(
      listNovaBootVolumeCandidates(scope, null),
    ).resolves.toMatchObject({
      ok: false,
    });
  });
});
