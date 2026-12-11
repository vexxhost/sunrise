import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getNovaShelfStatus } from "./nova-shelf-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherId = "3735a710-d548-4138-8bda-8a0a6037f67e";
const requestId = `req-${id}`;
const receipt = { action: "shelve", id, requestId };
const server = {
  id, tenant_id: "PROJECT-A", status: "SHELVED",
  "OS-EXT-STS:task_state": null,
};
const finish = (event: string, result = "Success") => ({
  event, finish_time: "2026-01-01T00:00:00Z", result, traceback: "private-backend-detail",
});
const shelfEvent = finish("compute_shelve_instance");
const action = {
  action: "shelve", instance_uuid: id, project_id: "PROJECT-A",
  request_id: requestId, message: null, events: [shelfEvent],
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Nova shelving notifications", () => {
  it.each([
    ["shelve", "SHELVED", "compute_shelve_instance"],
    ["shelve", "SHELVED_OFFLOADED", "compute_shelve_instance"],
    ["shelve", "SHELVED_OFFLOADED", "compute_shelve_offload_instance"],
    ["unshelve", "ACTIVE", "compute_start_instance"],
    ["unshelve", "ACTIVE", "compute_unshelve_instance"],
  ] as const)("verifies %s at %s with %s", async (kind, status, event) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status } })
      .mockResolvedValueOnce({ instanceAction: { ...action, action: kind, events: [finish(event)] } });
    const result = await getNovaShelfStatus(scope, { ...receipt, action: kind });
    expect(result).toMatchObject({ ok: true, data: "succeeded", scope });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
    expect(mock.read).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: `/servers/${id}` }));
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${id}/os-instance-actions/${requestId}`, apiVersion: "compute 2.79",
    }));
  });

  it.each([
    [{}, { events: undefined }, "pending"],
    [{ status: "ACTIVE" }, {}, "pending"],
    [{ "OS-EXT-STS:task_state": "shelving_offloading" }, {}, "pending"],
    [{}, { events: [{ ...shelfEvent, finish_time: null }], message: "Error" }, "pending"],
    [{}, { message: "Error", events: [finish("compute_shelve_instance", "Error")] }, "failed"],
    [{ status: "SHELVED_OFFLOADED" }, { events: [finish("schedule_instances", "Error")] }, "failed"],
    [{}, { message: "Error" }, "succeeded"],
    [{ status: "ERROR" }, { events: [], message: null }, "pending"],
    [{ status: "SOFT_DELETED" }, {}, "unverified"],
  ] as const)("only settles an identified terminal outcome %#", async (serverChanges, details, data) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, ...serverChanges } })
      .mockResolvedValueOnce({ instanceAction: { ...action, ...details } });
    await expect(getNovaShelfStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data });
  });

  it("does not mistake successful scheduling for completion of an unshelve", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ACTIVE" } })
      .mockResolvedValueOnce({
        instanceAction: { ...action, action: "unshelve", events: [finish("schedule_instances")] },
      });
    await expect(getNovaShelfStatus(scope, { ...receipt, action: "unshelve" }))
      .resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([
    { action: "unshelve" }, { request_id: `req-${otherId}` },
    { project_id: "other-project" }, { instance_uuid: otherId },
  ])("rejects a mismatched Activity response (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server })
      .mockResolvedValueOnce({ instanceAction: { ...action, ...changes } });
    await expect(getNovaShelfStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it.each([{ tenant_id: "other-project" }, { id: otherId }])(
    "does not read Activity for a mismatched server (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ server: { ...server, ...changes } });
      await expect(getNovaShelfStatus(scope, receipt)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
      expect(mock.read).toHaveBeenCalledOnce();
    },
  );

  it.each([[404, true], [503, true], [403, false]] as const)(
    "handles unavailable Activity status %s without asserting it failed",
    async (status, retryable) => {
      mock.read.mockResolvedValueOnce({ server })
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getNovaShelfStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("does not read Nova for invalid receipts, changed scope, or disabled Compute", async () => {
    await expect(getNovaShelfStatus(scope, { ...receipt, requestId: "invalid/route" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaShelfStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getNovaShelfStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getNovaShelfStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
