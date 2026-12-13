import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./capabilities-server", () => ({ magnumDetailApiVersion: async () => "container-infra 1.12" }));

import { getMagnumBoundsStatus } from "./magnum-bounds-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const nodeGroupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const receipt = { clusterId, nodeGroupId, minNodeCount: 0, maxNodeCount: 5 };
const cluster = { uuid: clusterId, project_id: "PROJECTA", status: "UPDATE_IN_PROGRESS", labels: { auto_scaling_enabled: "true" } };
const group = { uuid: nodeGroupId, cluster_id: clusterId, project_id: "PROJECT-A", role: "worker", node_count: 7 };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Magnum node-group capacity limits readback", () => {
  it.each([
    [0, 5, "UPDATE_IN_PROGRESS", "succeeded"],
    [0, 5, "UPDATE_FAILED", "succeeded"],
    [1, 5, "UPDATE_COMPLETE", "pending"],
    [0, 4, "UPDATE_COMPLETE", "pending"],
    [undefined, 5, "UPDATE_COMPLETE", "pending"],
    [0, null, "UPDATE_COMPLETE", "pending"],
    [0, 5, "DELETE_IN_PROGRESS", "unverified"],
  ] as const)("reads explicit range %s to %s at %s without claiming replica convergence", async (min_node_count, max_node_count, status, data) => {
    mock.read.mockResolvedValueOnce(cluster).mockResolvedValueOnce({
      nodegroup: { ...group, min_node_count, max_node_count, status, status_reason: "do-not-return" },
    });
    const result = await getMagnumBoundsStatus(scope, receipt);
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
    expect(mock.read.mock.calls.map(([options]) => options.path)).toEqual([
      `/clusters/${clusterId}`, `/clusters/${clusterId}/nodegroups/${nodeGroupId}`,
    ]);
  });

  it.each([{ status: "DELETE_IN_PROGRESS" }, { project_id: "other-project" }])(
    "does not read the child when the parent is not verified (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ ...cluster, ...changes });
      await expect(getMagnumBoundsStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data: "unverified" });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ uuid: clusterId }, { cluster_id: nodeGroupId }, { project_id: "other-project" }, { role: "master" }])(
    "does not settle a matching range with contradictory identity or role (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce(cluster)
        .mockResolvedValueOnce({ ...group, min_node_count: 0, max_node_count: 5, ...changes });
      await expect(getMagnumBoundsStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data: "unverified" });
    },
  );

  it.each([[401, false], [403, false], [404, false], [429, true], [503, true]] as const)(
    "does not infer a saved range from HTTP %i", async (status, retryable) => {
      mock.read.mockResolvedValueOnce(cluster)
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private response"));
      const result = await getMagnumBoundsStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private response");
    },
  );

  it("does not read Magnum with an invalid receipt, switched scope, or disabled service", async () => {
    await expect(getMagnumBoundsStatus(scope, { ...receipt, minNodeCount: 6 }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getMagnumBoundsStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getMagnumBoundsStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries network failures and preserves authentication redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(getMagnumBoundsStatus(scope, receipt)).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getMagnumBoundsStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
