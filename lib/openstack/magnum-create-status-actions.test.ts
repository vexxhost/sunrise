import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
  version: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./capabilities-server", () => ({ magnumDetailApiVersion: mock.version }));

import { getMagnumCreateStatus } from "./magnum-create-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const groupId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const clusterTarget = { kind: "magnum-cluster-create", id: clusterId };
const groupTarget = { kind: "magnum-node-group-create", id: groupId, clusterId };
const cluster = { uuid: clusterId, project_id: "PROJECT-A", status: "CREATE_COMPLETE" };
const group = { uuid: groupId, status: "CREATE_COMPLETE" };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.version.mockResolvedValue("container-infra 1.12");
});

describe("Magnum provisioning notifications", () => {
  it.each([
    ["CREATE_IN_PROGRESS", "pending"],
    ["CREATE_COMPLETE", "succeeded"],
    ["CREATE_FAILED", "failed"],
    [null, "pending"],
    ["UPDATE_COMPLETE", "unverified"],
    ["UPDATE_FAILED", "unverified"],
    ["DELETE_IN_PROGRESS", "unverified"],
  ] as const)("reads cluster status %s without forwarding health or status reason", async (status, data) => {
    mock.read.mockResolvedValueOnce({
      cluster: {
        ...cluster, status,
        health_status: "UNHEALTHY",
        status_reason: "private-backend-description",
        faults: { worker: "private-node-detail" },
      },
    });
    const result = await getMagnumCreateStatus(scope, clusterTarget);
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("private-");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/clusters/${clusterId}`, regionId: scope.regionId,
      serviceType: "container-infra", apiVersion: "container-infra 1.12",
    }));
  });

  it.each([
    [undefined, "pending"],
    ["CREATE_IN_PROGRESS", "pending"],
    ["CREATE_COMPLETE", "succeeded"],
    ["CREATE_FAILED", "failed"],
    ["UPDATE_COMPLETE", "unverified"],
    ["DELETE_FAILED", "unverified"],
  ] as const)("settles the exact child at %s, independently of a cluster update", async (status, data) => {
    mock.read.mockResolvedValueOnce({ ...cluster, status: "UPDATE_IN_PROGRESS" })
      .mockResolvedValueOnce({ nodegroup: { ...group, status } });
    await expect(getMagnumCreateStatus(scope, groupTarget))
      .resolves.toMatchObject({ ok: true, scope, data });
    expect(mock.read).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: `/clusters/${clusterId}` }));
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/clusters/${clusterId}/nodegroups/${groupId}`, regionId: scope.regionId,
    }));
  });

  it.each([{ uuid: groupId }, { project_id: "other-project" }, { project_id: undefined }])(
    "does not fetch a node group when parent identity is unverified (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ ...cluster, ...changes });
      await expect(getMagnumCreateStatus(scope, groupTarget)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ uuid: clusterId }, { cluster_id: groupId }, { project_id: "other-project" }])(
    "rejects a node group with conflicting identity (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce(cluster).mockResolvedValueOnce({ ...group, ...changes });
      await expect(getMagnumCreateStatus(scope, groupTarget)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not claim the node group was created while its parent is deleting", async () => {
    mock.read.mockResolvedValueOnce({ ...cluster, status: "DELETE_IN_PROGRESS" });
    await expect(getMagnumCreateStatus(scope, groupTarget))
      .resolves.toMatchObject({ ok: true, data: "unverified" });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([[404, true], [503, true], [403, false]] as const)(
    "handles unavailable Magnum status %s without asserting it failed",
    async (status, retryable) => {
      mock.read.mockResolvedValueOnce(cluster)
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getMagnumCreateStatus(scope, groupTarget);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("does not read Magnum for invalid receipts, changed scope, or disabled Kubernetes", async () => {
    await expect(getMagnumCreateStatus(scope, { ...groupTarget, clusterId: "wrong/path" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getMagnumCreateStatus(scope, groupTarget))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getMagnumCreateStatus(scope, clusterTarget))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getMagnumCreateStatus(scope, clusterTarget))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
