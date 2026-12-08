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

import { getNovaLaunchStatus } from "./nova-launch-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";

describe("Nova launch status readback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["BUILD", "spawning", "pending"],
    ["ACTIVE", "spawning", "pending"],
    ["ACTIVE", null, "succeeded"],
    ["ERROR", null, "failed"],
  ])(
    "maps %s with task state %s to %s without forwarding the fault payload",
    async (status, task, expected) => {
      mock.read.mockResolvedValue({
        server: {
          id,
          tenant_id: scope.projectId,
          status,
          "OS-EXT-STS:task_state": task,
          fault: { details: "internal details" },
        },
      });
      const result = await getNovaLaunchStatus(scope, id);
      expect(result).toMatchObject({ ok: true, data: expected });
      expect(mock.read).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          path: `/servers/${id}`,
          regionId: scope.regionId,
          apiVersion: "compute 2.79",
        }),
      );
      expect(JSON.stringify(result)).not.toContain("internal details");
    },
  );

  it("will not read Nova once the session changes scope", async () => {
    mock.guard.mockResolvedValue({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getNovaLaunchStatus(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("does not report success for a resource owned by a different project", async () => {
    mock.read.mockResolvedValue({
      server: { id, tenant_id: "project-b", status: "ACTIVE" },
    });
    await expect(getNovaLaunchStatus(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found", retryable: false },
    });
  });

  it("does not treat a transient 404 as a launch failure", async () => {
    mock.read.mockRejectedValue(new OpenStackRequestError(404, "Not found"));
    await expect(getNovaLaunchStatus(scope, id)).resolves.toMatchObject({
      ok: false,
      error: { retryable: true },
    });
  });

  it("preserves auth redirects", async () => {
    mock.read.mockImplementation(() => redirect("/auth/refresh"));
    await expect(getNovaLaunchStatus(scope, id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});
