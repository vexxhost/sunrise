import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), nova: vi.fn(), share: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.nova }));
vi.mock("./manila-server", () => ({ getShare: mock.share }));

import { getResizeStatus } from "./resize-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const requestId = `req-${id}`;
const instance = { kind: "instance-resize", id, requestId, flavorId: "flavor-b" };
const share = { kind: "share-resize", id, size: 2, direction: "extend" };
const server = {
  id, tenant_id: "PROJECT-A", status: "VERIFY_RESIZE", locked: false,
  flavor: { id: instance.flavorId }, "OS-EXT-STS:task_state": null,
};
const finish = { event: "compute_finish_resize", finish_time: "2026-01-01T00:00:00Z", result: "Success" };
const action = { action: "resize", instance_uuid: id, project_id: "PROJECT-A", request_id: requestId, message: null, events: [finish] };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Nova resize notifications", () => {
  it.each([
    [{}, {}, "review-required"],
    [{ status: "ACTIVE" }, {}, "succeeded"],
    [{ status: "SHUTOFF" }, { events: [{ ...finish, event: "compute_finish_snapshot_based_resize_at_dest" }] }, "succeeded"],
    [{ status: "ACTIVE", flavor: { id: "old" } }, {}, "unverified"],
    [{ status: "ACTIVE", flavor: { id: "old" } }, { events: [], message: "Error" }, "failed"],
    [{ status: "RESIZE" }, { events: [], message: "Error" }, "pending"],
    [{ "OS-EXT-STS:task_state": "resize_confirming" }, {}, "pending"],
    [{ locked: true }, {}, "pending"],
    [{}, { events: [] }, "pending"],
    [{}, { message: "Error", events: [{ ...finish, result: "Error" }] }, "failed"],
    [{}, { message: "Error" }, "review-required"],
  ] as const)("settles matching readbacks %#", async (serverChanges, actionChanges, expected) => {
    mock.nova.mockResolvedValueOnce({ server: { ...server, ...serverChanges } })
      .mockResolvedValueOnce({ instanceAction: { ...action, ...actionChanges, host: "private-host" } });
    const result = await getResizeStatus(scope, instance);
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private-host");
    expect(mock.nova).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: `/servers/${id}`, apiVersion: "compute 2.46" }));
    expect(mock.nova).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: `/servers/${id}/os-instance-actions/${requestId}`, apiVersion: "compute 2.79" }));
  });

  it.each([{ request_id: "other" }, { project_id: "other" }, { action: "rebuild" }])(
    "does not settle a different action (%j)", async (changes) => {
      mock.nova.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: { ...action, ...changes } });
      await expect(getResizeStatus(scope, instance)).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
    },
  );

  it("does not ask for action events if instance ownership is unverified", async () => {
    mock.nova.mockResolvedValue({ server: { ...server, tenant_id: "other" } });
    await expect(getResizeStatus(scope, instance)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.nova).toHaveBeenCalledTimes(1);
  });

  it("retries a transient missing action, but not a denied one", async () => {
    mock.nova.mockResolvedValueOnce({ server }).mockRejectedValueOnce(new OpenStackRequestError(404, "not found"));
    await expect(getResizeStatus(scope, instance)).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.nova.mockResolvedValueOnce({ server }).mockRejectedValueOnce(new OpenStackRequestError(403, "forbidden"));
    await expect(getResizeStatus(scope, instance)).resolves.toMatchObject({ ok: false, error: { code: "permission-denied", retryable: false } });
  });
});

describe("Manila resize notifications", () => {
  it.each([
    ["extend", "available", 1, "pending"],
    ["extend", "extending", 2, "pending"],
    ["extend", "available", 2, "succeeded"],
    ["extend", "extending_error", 1, "failed"],
    ["extend", "shrinking_error", 1, "unverified"],
    ["shrink", "shrinking", 2, "pending"],
    ["shrink", "available", 2, "succeeded"],
    ["shrink", "shrinking_error", 3, "failed"],
    ["shrink", "shrinking_possible_data_loss_error", 3, "failed"],
    ["shrink", "error_deleting", 3, "unverified"],
  ])("%s with %s and size %s is %s", async (direction, status, size, expected) => {
    mock.share.mockResolvedValueOnce({ id, project_id: scope.projectId, size, status, host: "private-host" });
    const result = await getResizeStatus(scope, { ...share, direction });
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private-host");
  });

  it("does not settle a share whose ownership is missing", async () => {
    mock.share.mockResolvedValueOnce({ id, size: 2, status: "available" });
    await expect(getResizeStatus(scope, share)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });

  it("does not report success for a recycled share at the target size", async () => {
    mock.share.mockResolvedValueOnce({ id, project_id: scope.projectId, size: 2, status: "available", is_soft_deleted: true });
    await expect(getResizeStatus(scope, share)).resolves.toMatchObject({ ok: true, data: "unverified" });
  });
});

it("does not read either service for invalid receipts, changed scope, or disabled services", async () => {
  await expect(getResizeStatus(scope, { ...instance, requestId: "bad/route" }))
    .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
  expect(mock.guard).not.toHaveBeenCalled();
  mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
  await expect(getResizeStatus(scope, share)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
  mock.enabled.mockReturnValueOnce(false);
  await expect(getResizeStatus(scope, instance)).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
  expect(mock.nova).not.toHaveBeenCalled();
  expect(mock.share).not.toHaveBeenCalled();
});

it("preserves authentication redirects", async () => {
  mock.share.mockImplementationOnce(() => redirect("/auth/refresh"));
  await expect(getResizeStatus(scope, share)).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
});
