import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  read: vi.fn(),
  mutate: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));

import { setCinderVolumeBootable } from "./cinder-volume-bootable-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const target = { id, bootable: true };
const volume = {
  id,
  status: "available",
  attachments: [],
  bootable: "False",
  "os-vol-tenant-attr:tenant_id": scope.projectId,
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.read.mockResolvedValue({ volume });
  mock.mutate.mockImplementation(async ({ transform }) => ({
    ok: true,
    data: transform(null, 200),
  }));
});

describe("Cinder bootable flag", () => {
  it.each([
    ["False", true],
    ["True", false],
    [true, false],
    [false, true],
  ])(
    "sets a native boolean %s -> %s without writing other fields",
    async (current, bootable) => {
      mock.read.mockResolvedValueOnce({
        volume: { ...volume, bootable: current },
      });
      await expect(
        setCinderVolumeBootable(scope, { id: id.toUpperCase(), bootable }),
      ).resolves.toMatchObject({ ok: true, data: null });
      expect(mock.read).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          serviceType: "volumev3",
          regionId: scope.regionId,
          path: `/volumes/${id}`,
        }),
      );
      expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          scope,
          method: "POST",
          path: `/volumes/${id}/action`,
          apiVersion: "volume 3.0",
          body: { "os-set_bootable": { bootable } },
          invalidates: ["/compute/volumes", `/compute/volumes/${id}`],
        }),
      );
      expect(() => mock.mutate.mock.calls[0][0].transform(null, 202)).toThrow();
    },
  );

  it("does not write again if Cinder already reports the requested flag", async () => {
    await expect(
      setCinderVolumeBootable(scope, { ...target, bootable: false }),
    ).resolves.toMatchObject({ ok: true, data: null });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([{ id: "../../volumes" }, { bootable: "false" }, { bootable: 1 }])(
    "rejects malformed input %j before calling Cinder",
    async (fields) => {
      await expect(
        setCinderVolumeBootable(scope, { ...target, ...fields }),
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
    [{ status: "awaiting-transfer" }, "conflict"],
    [{ attachments: [{}] }, "conflict"],
    [{ attachments: undefined }, "not-found"],
    [{ id: "1a2cfe02-2296-4367-a537-16eae9d45d63" }, "not-found"],
    [{ "os-vol-tenant-attr:tenant_id": "project-b" }, "not-found"],
    [{ "os-vol-tenant-attr:tenant_id": undefined }, "not-found"],
    [{ bootable: undefined }, "invalid-response"],
    [{ bootable: "unknown" }, "invalid-response"],
  ])("fails closed for %j", async (fields, code) => {
    mock.read.mockResolvedValueOnce({ volume: { ...volume, ...fields } });
    await expect(setCinderVolumeBootable(scope, target)).resolves.toMatchObject(
      { ok: false, error: { code } },
    );
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not contact Cinder on a changed session or disabled service", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(setCinderVolumeBootable(scope, target)).resolves.toMatchObject(
      { ok: false, error: { code: "context-changed" } },
    );
    mock.enabled.mockReturnValue(false);
    await expect(setCinderVolumeBootable(scope, target)).resolves.toMatchObject(
      { ok: false, error: { code: "service-unavailable" } },
    );
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("keeps Cinder permission and connection errors distinct", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(403, "Denied"));
    await expect(setCinderVolumeBootable(scope, target)).resolves.toMatchObject(
      { ok: false, error: { status: 403, retryable: false } },
    );
    mock.read.mockRejectedValueOnce(
      new OpenStackConnectionError("Unavailable"),
    );
    await expect(setCinderVolumeBootable(scope, target)).resolves.toMatchObject(
      { ok: false, error: { code: "network-error", retryable: true } },
    );
    expect(mock.mutate).not.toHaveBeenCalled();
  });
});
