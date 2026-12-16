import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  version: vi.fn(),
  read: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  cinderDetailApiVersion: mock.version,
}));

import {
  getCinderVolumeRetypeStatus,
  retypeCinderVolume,
} from "./cinder-volume-retype-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const previousTypeId = "1a2cfe02-2296-4367-a537-16eae9d45d63";
const targetTypeId = "92481c08-63e6-412e-a6bb-bc0937008aa2";
const receipt = { id, previousTypeId, targetTypeId };
const source = {
  id,
  name: "Fixture data",
  status: "available",
  attachments: [],
  multiattach: false,
  volume_type_id: previousTypeId,
  "os-vol-tenant-attr:tenant_id": scope.projectId,
};
const target = {
  id: targetTypeId,
  name: "Class 2",
  is_public: true,
  extra_specs: {},
};
const path = `/volumes/${id}`;
const targetPath = `/types/${targetTypeId}`;
const snapshotPath = `/snapshots/detail?volume_id=${id}&limit=1`;

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.version.mockResolvedValue("volume 3.65");
  mock.read.mockImplementation(async ({ path: current }: { path: string }) => {
    if (current === path) return { volume: source };
    if (current === targetPath) return { volume_type: target };
    if (current === snapshotPath) return { snapshots: [] };
    throw new Error(`Unexpected read: ${current}`);
  });
  mock.mutate.mockImplementation(async ({ transform }) => ({
    ok: true,
    data: transform(null, 202),
    scope,
  }));
});

describe("Cinder retype submission", () => {
  it("checks exact IDs, public destination, snapshot absence and the latest detached state before native retype", async () => {
    await expect(
      retypeCinderVolume(scope, {
        ...receipt,
        targetTypeId: targetTypeId.toUpperCase(),
        migration_policy: "on-demand",
      }),
    ).resolves.toMatchObject({
      ok: true,
      data: { ...receipt, name: source.name },
    });
    expect(mock.read.mock.calls.map(([request]) => request.path)).toEqual([
      path,
      targetPath,
      snapshotPath,
      path,
    ]);
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `${path}/action`,
        method: "POST",
        scope,
        apiVersion: "volume 3.65",
        body: {
          "os-retype": { new_type: targetTypeId, migration_policy: "never" },
        },
      }),
    );
    expect(() => mock.mutate.mock.calls[0][0].transform(null, 200)).toThrow();
  });

  it.each([
    { targetTypeId: previousTypeId },
    { targetTypeId: "fast" },
    { id: "../../volumes" },
  ])(
    "rejects malformed or unchanged intent %j before contacting Cinder",
    async (fields) => {
      await expect(
        retypeCinderVolume(scope, { ...receipt, ...fields }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mock.read).not.toHaveBeenCalled();
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ status: "in-use" }, "conflict"],
    [{ attachments: [{}] }, "conflict"],
    [{ group_id: id }, "conflict"],
    [{ consistencygroup_id: id }, "conflict"],
    [{ volume_type_id: targetTypeId }, "conflict"],
    [{ multiattach: true }, "conflict"],
    [{ "os-vol-tenant-attr:tenant_id": "project-b" }, "not-found"],
    [{ "os-vol-tenant-attr:tenant_id": undefined }, "not-found"],
  ])("rejects an ineligible or unowned source: %j", async (fields, code) => {
    mock.read.mockResolvedValueOnce({ volume: { ...source, ...fields } });
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { code },
    });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    { id: previousTypeId },
    { is_public: false },
    { extra_specs: undefined },
  ])("rejects an unverifiable destination: %j", async (fields) => {
    mock.read
      .mockResolvedValueOnce({ volume: source })
      .mockResolvedValueOnce({ volume_type: { ...target, ...fields } });
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([
    [{ snapshots: [{ id }] }, { ...source }],
    [{ snapshots: [], snapshots_links: [{ rel: "next" }] }, { ...source }],
    [{ snapshots: [] }, { ...source, status: "in-use" }],
    [{ snapshots: [] }, { ...source, volume_type_id: targetTypeId }],
  ])(
    "does not write after a snapshot or a late source change",
    async (snapshots, current) => {
      mock.read
        .mockResolvedValueOnce({ volume: source })
        .mockResolvedValueOnce({ volume_type: target })
        .mockResolvedValueOnce(snapshots)
        .mockResolvedValueOnce({ volume: current });
      await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
        ok: false,
        error: { code: "conflict" },
      });
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it("checks scope, service eligibility and the detail version before any resource reads", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValueOnce(false);
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    mock.version.mockResolvedValueOnce("volume 3.62");
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("surfaces permission errors without submitting the retype", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(403, "Denied"));
    await expect(retypeCinderVolume(scope, receipt)).resolves.toMatchObject({
      ok: false,
      error: { status: 403 },
    });
    expect(mock.mutate).not.toHaveBeenCalled();
  });
});

describe("Cinder retype readback", () => {
  it.each([
    ["retyping", previousTypeId, "pending"],
    ["retyping", targetTypeId, "pending"],
    ["available", previousTypeId, "pending"],
    ["available", targetTypeId, "succeeded"],
    ["in-use", targetTypeId, "succeeded"],
    ["error", previousTypeId, "failed"],
    ["deleting", targetTypeId, "unverified"],
    ["available", id, "unverified"],
  ])(
    "observes %s and exact type %s as %s",
    async (status, volume_type_id, data) => {
      mock.read.mockResolvedValueOnce({
        volume: { ...source, status, volume_type_id },
      });
      await expect(
        getCinderVolumeRetypeStatus(scope, receipt),
      ).resolves.toMatchObject({ ok: true, data });
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it("never settles from the correct type on a foreign volume", async () => {
    mock.read.mockResolvedValueOnce({
      volume: {
        ...source,
        volume_type_id: targetTypeId,
        "os-vol-tenant-attr:tenant_id": "project-b",
      },
    });
    await expect(
      getCinderVolumeRetypeStatus(scope, receipt),
    ).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });
});
