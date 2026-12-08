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
vi.mock("./manila-server", () => ({ getShare: mock.read }));

import { getManilaShareCreateStatus } from "./manila-share-create-status-actions";

const scope = {
  projectId: "46c46c4d397f48728e0affe7c1fe5c40",
  regionId: "RegionOne",
};
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const owner = "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40";

describe("Manila share creation status", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["creating", "pending"],
    ["available", "succeeded"],
    ["error", "failed"],
    ["extending_error", "pending"],
    ["error_deleting", "pending"],
  ])(
    "maps %s to %s without forwarding the share payload",
    async (status, expected) => {
      mock.read.mockResolvedValue({
        id,
        project_id: owner,
        status,
        access_rules_status: "error",
        host: "internal host",
      });
      const result = await getManilaShareCreateStatus(scope, id.toUpperCase());
      expect(result).toMatchObject({ ok: true, data: expected, scope });
      expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
      expect(mock.read).toHaveBeenCalledExactlyOnceWith(id);
      expect(JSON.stringify(result)).not.toContain("internal host");
    },
  );

  it.each([
    { id, project_id: "another-project", is_public: true },
    { id, project_id: undefined },
    { id: "1901c75e-44ee-4e88-9763-99116fec51e8", project_id: owner },
  ])(
    "does not settle creation without the expected identity (%j)",
    async (identity) => {
      mock.read.mockResolvedValue({ ...identity, status: "available" });
      await expect(
        getManilaShareCreateStatus(scope, id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not read Manila with an invalid ID, changed scope, or disabled service", async () => {
    await expect(
      getManilaShareCreateStatus(scope, "invalid"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getManilaShareCreateStatus(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValue(false);
    await expect(getManilaShareCreateStatus(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: false },
    });
    expect(mock.enabled).toHaveBeenCalledExactlyOnceWith(
      {},
      "share",
      scope.regionId,
    );
    expect(mock.read).not.toHaveBeenCalled();
  });

  it.each([
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
  ])(
    "treats a %s read as unverified, not failed",
    async (status, code, retryable) => {
      mock.read.mockRejectedValue(
        new OpenStackRequestError(status, "read failed"),
      );
      await expect(
        getManilaShareCreateStatus(scope, id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code, retryable },
      });
    },
  );

  it("preserves auth redirects", async () => {
    mock.read.mockImplementation(() => redirect("/auth/refresh"));
    await expect(getManilaShareCreateStatus(scope, id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});
