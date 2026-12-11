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

import { getNovaLaunchBatchStatus, getNovaLaunchStatus } from "./nova-launch-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const secondId = "6135a710-d548-4138-8bda-8a0a6037f67d";
const receipt = "r-abcdef12";
const hostFault = {
  message: "No valid host was found. There are not enough hosts available.",
  details: "internal traceback",
};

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

  it("returns an allowlisted reason for a confirmed fault without forwarding any Nova fault text", async () => {
    mock.read.mockResolvedValue({
      server: { id, tenant_id: scope.projectId, status: "ERROR", fault: hostFault },
    });
    const result = await getNovaLaunchStatus(scope, id);
    expect(result).toMatchObject({
      ok: true,
      data: { state: "failed", reason: "nova-no-valid-host" },
    });
    expect(JSON.stringify(result)).not.toContain(hostFault.message);
    expect(JSON.stringify(result)).not.toContain(hostFault.details);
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

  const failed = { id, tenant_id: scope.projectId, status: "ERROR", fault: hostFault };
  const ready = { id: secondId, tenant_id: scope.projectId, status: "ACTIVE" };

  it("settles a reservation with mixed results using the verified failed instance", async () => {
    mock.read.mockResolvedValue({ servers: [ready, failed] });
    await expect(getNovaLaunchBatchStatus(scope, receipt, 2)).resolves.toMatchObject({
      ok: true,
      data: {
        state: "failed",
        batch: { failedCount: 1, failedInstanceId: id },
      },
    });
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: "/servers/detail?reservation_id=r-abcdef12&limit=3",
      regionId: scope.regionId,
    }));
  });

  it("reports all-ready and all-failed batches without forwarding unrecognized fault text", async () => {
    mock.read.mockResolvedValueOnce({ servers: [ready, { ...ready, id }] })
      .mockResolvedValueOnce({ servers: [failed, {
        ...failed, id: secondId, fault: { message: "another fault" },
      }] });
    await expect(getNovaLaunchBatchStatus(scope, receipt, 2)).resolves.toMatchObject({
      ok: true, data: "succeeded",
    });
    const result = await getNovaLaunchBatchStatus(scope, receipt, 2);
    expect(result).toMatchObject({
      ok: true,
      data: { state: "failed", batch: { failedCount: 2, failedInstanceId: id } },
    });
    expect(result).not.toHaveProperty("data.reason");
    expect(JSON.stringify(result)).not.toContain("another fault");
  });

  it.each([
    { servers: [] },
    { servers: [failed] },
    { servers: [failed, { ...ready, "OS-EXT-STS:task_state": "spawning" }] },
    { servers: [failed, ready], servers_links: [{ rel: "next" }] },
  ])("does not settle an incomplete reservation", async (response) => {
    mock.read.mockResolvedValue(response);
    await expect(getNovaLaunchBatchStatus(scope, receipt, 2)).resolves.toMatchObject({
      ok: true, data: "pending",
    });
  });

  it.each([
    [failed, { ...ready, tenant_id: "project-b" }],
    [failed, { ...ready, "OS-EXT-SRV-ATTR:reservation_id": "r-unrelated" }],
    [failed, failed],
    [failed, ready, { ...ready, id: "eff34be8-0a6b-4abf-a00c-566117ae3c96" }],
  ])("refuses a result that cannot be verified against the reservation", async (...servers) => {
    mock.read.mockResolvedValue({ servers });
    await expect(getNovaLaunchBatchStatus(scope, receipt, 2)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it("rejects malformed or oversized reservations before reading Nova", async () => {
    for (const [reservation, count] of [["invalid", 2], [receipt, 51]]) {
      await expect(getNovaLaunchBatchStatus(scope, reservation, count)).resolves.toMatchObject({
        ok: false, error: { code: "validation-failed" },
      });
    }
    expect(mock.read).not.toHaveBeenCalled();
  });
});
