import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getCinderVolumeCreateStatus } from "./cinder-volume-create-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";

describe("Cinder volume creation status", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["creating", "pending"],
    ["downloading", "pending"],
    ["available", "succeeded"],
    ["in-use", "succeeded"],
    ["error", "failed"],
    ["error_deleting", "pending"],
  ])(
    "maps %s to %s without forwarding the volume payload",
    async (status, expected) => {
      mock.read.mockResolvedValue({
        volume: {
          id,
          "os-vol-tenant-attr:tenant_id": scope.projectId,
          status,
          "os-vol-host-attr:host": "internal host",
        },
      });
      const result = await getCinderVolumeCreateStatus(scope, id.toUpperCase());
      expect(result).toMatchObject({ ok: true, data: expected });
      expect(mock.read).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          serviceType: "volumev3",
          path: `/volumes/${id}`,
          regionId: scope.regionId,
          apiVersion: "volume 3.0",
        }),
      );
      expect(JSON.stringify(result)).not.toContain("internal host");
    },
  );

  it.each(["project-b", undefined])(
    "ignores an otherwise available volume with unverified owner %s",
    async (projectId) => {
      mock.read.mockResolvedValue({
        volume: {
          id,
          status: "available",
          "os-vol-tenant-attr:tenant_id": projectId,
        },
      });
      await expect(
        getCinderVolumeCreateStatus(scope, id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not read Cinder when the project changes or when storage is disabled", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { code: "context-changed" },
      },
    );
    mock.enabled.mockReturnValue(false);
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { code: "service-unavailable", retryable: false },
      },
    );
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("does not treat a transient 404 as a creation failure", async () => {
    mock.read.mockRejectedValue(new OpenStackRequestError(404, "Not found"));
    await expect(getCinderVolumeCreateStatus(scope, id)).resolves.toMatchObject(
      {
        ok: false,
        error: { retryable: true },
      },
    );
  });

  it("preserves auth redirects", async () => {
    mock.read.mockImplementation(() => redirect("/auth/refresh"));
    await expect(getCinderVolumeCreateStatus(scope, id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});
