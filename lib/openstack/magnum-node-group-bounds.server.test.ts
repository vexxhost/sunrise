import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  guard: vi.fn(), cluster: vi.fn(), group: vi.fn(), mutate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: () => ({ disabledServices: [], disabledServicesByRegion: {} }),
}));
vi.mock("./magnum-server", () => ({
  getOwnedClusterStatus: mock.cluster,
  getOwnedNodeGroupStatus: mock.group,
}));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));

import { updateMagnumNodeGroupBounds } from "./magnum-node-group-bounds.server";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const nodeGroupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const groupPath = `/clusters/${clusterId}/nodegroups/${nodeGroupId}`;
const initial = { role: "worker", nodeCount: 2, minNodeCount: 1, maxNodeCount: 4, status: "UPDATE_COMPLETE" };
const update = (minNodeCount: number, maxNodeCount: number) =>
  updateMagnumNodeGroupBounds(scope, clusterId, nodeGroupId, { minNodeCount, maxNodeCount });

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.cluster.mockResolvedValue({ status: "UPDATE_COMPLETE" });
  mock.group.mockResolvedValue(initial);
  mock.mutate.mockImplementation(async ({ method, transform }) => ({
    ok: true,
    status: "success",
    data: transform(method === "PATCH" ? { uuid: nodeGroupId, cluster_id: clusterId } : { uuid: clusterId }, 202),
    message: "Accepted",
    scope,
    requestId: `req-${mock.mutate.mock.calls.length}`,
  }));
});
afterEach(() => vi.useRealTimers());

describe("Magnum node-group bounds submission", () => {
  it("returns an exact queued range for a single PATCH without treating it as saved", async () => {
    const result = await update(1, 5);
    expect(result).toMatchObject({
      ok: true, data: { clusterId, nodeGroupId, minNodeCount: 1, maxNodeCount: 5 },
      requestId: "req-1", scope,
    });
    expect(mock.group).toHaveBeenCalledExactlyOnceWith(clusterId, nodeGroupId, scope.regionId, scope.projectId);
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PATCH",
      path: groupPath,
      body: [{ op: "replace", path: "/max_node_count", value: 5 }],
    }));
    const [{ transform }] = mock.mutate.mock.calls[0];
    expect(() => transform({ uuid: nodeGroupId }, 200)).toThrow("did not acknowledge");
    expect(() => transform({ uuid: nodeGroupId, cluster_id: nodeGroupId }, 202)).toThrow("did not acknowledge");
    expect(() => transform({ uuid: nodeGroupId, project_id: "another-project" }, 202)).toThrow("did not acknowledge");
    expect(() => transform({ uuid: clusterId }, 202)).toThrow("did not acknowledge");
  });

  it("plans against an inherited ceiling but writes an explicit maximum", async () => {
    mock.group.mockResolvedValueOnce({ ...initial, maxNodeCount: undefined, labeledMaxNodeCount: 6 });
    await expect(update(1, 2)).resolves.toMatchObject({
      ok: true, data: { minNodeCount: 1, maxNodeCount: 2 },
    });
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "PATCH", body: [{ op: "add", path: "/max_node_count", value: 2 }],
    }));
  });

  it.each([
    [3, 5, 2, 5, 3, [{ op: "replace", path: "/min_node_count", value: 3 }]],
    [0, 1, 0, 2, 1, [{ op: "replace", path: "/max_node_count", value: 1 }]],
  ] as const)("checks stored intermediate values before committing limits of %i to %i", async (min, max, prepMin, prepMax, desiredCount, patch) => {
    vi.useFakeTimers();
    const prepared = { ...initial, minNodeCount: prepMin, maxNodeCount: prepMax };
    mock.group.mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(prepared)
      .mockResolvedValueOnce({ ...prepared, nodeCount: desiredCount });
    const submission = update(min, max);
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.mutate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(submission).resolves.toMatchObject({
      ok: true, requestId: "req-3", data: { nodeGroupId, minNodeCount: min, maxNodeCount: max },
    });
    expect(mock.mutate.mock.calls.map(([options]) => options.body)).toEqual([
      [{ op: "replace", path: "/min_node_count", value: prepMin }, { op: "replace", path: "/max_node_count", value: prepMax }],
      { node_count: desiredCount, nodegroup: nodeGroupId },
      patch,
    ]);
    expect(mock.mutate.mock.invocationCallOrder[1]).toBeGreaterThan(mock.group.mock.invocationCallOrder[2]);
    expect(mock.mutate.mock.invocationCallOrder[2]).toBeGreaterThan(mock.group.mock.invocationCallOrder[3]);
  });

  it("leaves a timed-out preparatory change inline and never submits the final limits", async () => {
    vi.useFakeTimers();
    const submission = update(3, 5);
    await vi.advanceTimersByTimeAsync(21_000);
    await expect(submission).resolves.toMatchObject({
      ok: false, error: {
        requestId: "req-1", message: expect.stringContaining("preparatory change"),
      },
    });
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });

  it("does not hide earlier accepted stages when a later mutation is rejected", async () => {
    mock.group.mockResolvedValueOnce(initial).mockResolvedValueOnce({ ...initial, minNodeCount: 2, maxNodeCount: 5 });
    mock.mutate.mockImplementationOnce(async () => ({
      ok: true, data: null, requestId: "req-prepared", scope,
    })).mockResolvedValueOnce({
      ok: false, error: { code: "conflict", message: "Node group changed.", retryable: true },
    });
    await expect(update(3, 5)).resolves.toMatchObject({
      ok: false, error: { requestId: "req-prepared", message: expect.stringContaining("earlier change was accepted") },
    });
    expect(mock.mutate).toHaveBeenCalledTimes(2);
  });

  it("rejects no-op and invalid limits without submitting a mutation", async () => {
    await expect(update(5, 2)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    await expect(update(1, 4)).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([null, { ...initial, role: "master" }, { ...initial, status: "UPDATE_IN_PROGRESS" }])(
    "does not mutate an unverified, control-plane or already changing group (%j)", async (group) => {
      mock.group.mockResolvedValueOnce(group);
      await expect(update(1, 5)).resolves.toMatchObject({ ok: false });
      expect(mock.mutate).not.toHaveBeenCalled();
    },
  );

  it("does not read children of an unverified parent", async () => {
    mock.cluster.mockResolvedValueOnce(null);
    await expect(update(1, 5)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mock.group).not.toHaveBeenCalled();
  });
});
