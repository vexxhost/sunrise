import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./capabilities-server", () => ({ magnumDetailApiVersion: async () => "container-infra 1.12" }));

import { getMagnumResizeStatus } from "./magnum-resize-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const nodeGroupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const otherId = "8806efa2-3005-4cfc-b681-6d3e2f5afce4";
const receipt = { clusterId, nodeGroupId, previousNodeCount: 2, nodeCount: 4, canVerifyFailure: true };
const cluster = { uuid: clusterId, project_id: "PROJECTA", status: "UPDATE_IN_PROGRESS" };
const group = { uuid: nodeGroupId, cluster_id: clusterId, project_id: "PROJECT-A", role: "worker" };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Magnum manual node group resize readback", () => {
  it.each([
    [2, "UPDATE_COMPLETE", true, "pending"],
    [4, "UPDATE_IN_PROGRESS", true, "pending"],
    [4, "CREATE_COMPLETE", true, "pending"],
    [4, "UPDATE_COMPLETE", true, "succeeded"],
    [2, "UPDATE_FAILED", true, "failed"],
    [4, "UPDATE_FAILED", true, "failed"],
    [2, "UPDATE_FAILED", false, "pending"],
    [3, "UPDATE_IN_PROGRESS", true, "pending"],
    [3, "UPDATE_COMPLETE", true, "unverified"],
    [3, "UPDATE_FAILED", true, "unverified"],
    [4, "DELETE_IN_PROGRESS", true, "unverified"],
    [undefined, "UPDATE_COMPLETE", true, "unverified"],
  ] as const)("reads count %s at %s with failure evidence %s as %s", async (node_count, status, canVerifyFailure, data) => {
    mock.read.mockResolvedValueOnce(cluster)
      .mockResolvedValueOnce({ nodegroup: { ...group, node_count, status, status_reason: "do-not-return" } });
    const result = await getMagnumResizeStatus(scope, { ...receipt, canVerifyFailure });
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
    expect(mock.read.mock.calls.map(([options]) => options.path)).toEqual([
      `/clusters/${clusterId}`, `/clusters/${clusterId}/nodegroups/${nodeGroupId}`,
    ]);
  });

  it("can finish a worker resize down to zero", async () => {
    mock.read.mockResolvedValueOnce(cluster)
      .mockResolvedValueOnce({ ...group, node_count: 0, status: "UPDATE_COMPLETE" });
    await expect(getMagnumResizeStatus(scope, { ...receipt, nodeCount: 0 }))
      .resolves.toMatchObject({ ok: true, data: "succeeded" });
  });

  it.each([["worker", "unverified"], ["master", "succeeded"]])(
    "does not confuse autoscaler-managed worker capacity with a manual resize (%s)", async (role, data) => {
      mock.read.mockResolvedValueOnce({ ...cluster, labels: { auto_scaling_enabled: true } })
        .mockResolvedValueOnce({ ...group, role, node_count: 3, status: "UPDATE_COMPLETE" });
      await expect(getMagnumResizeStatus(scope, { ...receipt, nodeCount: 3 }))
        .resolves.toMatchObject({ ok: true, data });
    },
  );

  it.each([{ uuid: otherId }, { project_id: "another-project" }, { status: "DELETE_IN_PROGRESS" }])(
    "does not inspect a node group from an unverified parent (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ ...cluster, ...changes });
      await expect(getMagnumResizeStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data: "unverified" });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ uuid: otherId }, { cluster_id: otherId }, { project_id: "another-project" }])(
    "does not settle a child with contradictory identity (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce(cluster)
        .mockResolvedValueOnce({ ...group, ...changes, node_count: 4, status: "UPDATE_COMPLETE" });
      await expect(getMagnumResizeStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data: "unverified" });
    },
  );

  it("does not mistake the cluster's failure for a node group resize failure", async () => {
    mock.read.mockResolvedValueOnce({ ...cluster, status: "UPDATE_FAILED" })
      .mockResolvedValueOnce({ ...group, node_count: 2, status: "UPDATE_COMPLETE" });
    await expect(getMagnumResizeStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([[401, false], [403, false], [404, false], [429, true], [503, true]] as const)(
    "does not infer an outcome from HTTP %i", async (status, retryable) => {
      mock.read.mockResolvedValueOnce(cluster)
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private response"));
      const result = await getMagnumResizeStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private response");
    },
  );

  it("does not contact Magnum with a malformed receipt, switched scope or disabled service", async () => {
    await expect(getMagnumResizeStatus(scope, { ...receipt, nodeCount: -1 }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getMagnumResizeStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getMagnumResizeStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries network failures and preserves authentication redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(getMagnumResizeStatus(scope, receipt)).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getMagnumResizeStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
