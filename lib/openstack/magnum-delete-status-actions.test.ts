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
vi.mock("./capabilities-server", () => ({ magnumDetailApiVersion: async () => "container-infra 1.12" }));

import { getMagnumClusterDeleteStatus, getMagnumNodeGroupDeleteStatus } from "./magnum-delete-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const otherId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const receipt = { clusterId, canVerifyFailure: true };
const cluster = { uuid: clusterId, project_id: "PROJECT-A" };
const missing = () => new OpenStackRequestError(404, "private response");

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Magnum node-group deletion readback", () => {
  const nodeGroupId = otherId;
  const siblingId = "02d0c871-3b4e-4d51-8899-50b9776e7553";
  const groupReceipt = { ...receipt, nodeGroupId };
  const parent = { ...cluster, status: "UPDATE_COMPLETE" };
  const inventoryPath = `/clusters/${clusterId}/nodegroups?limit=100&sort_key=id&sort_dir=asc`;
  const group = { uuid: nodeGroupId, cluster_id: clusterId, project_id: "PROJECT-A" };

  it("checks all pages after a detail 404 and rechecks the parent before success", async () => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ nodegroups: [{ uuid: siblingId }], next: "https://not-the-catalog.invalid/" })
      .mockResolvedValueOnce({ nodegroups: [] })
      .mockResolvedValueOnce(parent);
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "succeeded" });
    expect(mock.read.mock.calls.map(([options]) => options.path)).toEqual([
      `/clusters/${clusterId}`, `/clusters/${clusterId}/nodegroups/${nodeGroupId}`,
      inventoryPath, `${inventoryPath}&marker=${siblingId}`, `/clusters/${clusterId}`,
    ]);
  });

  it("continues waiting if the missing child still appears on a later page", async () => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ nodegroups: [{ uuid: siblingId }], next: "has-more" })
      .mockResolvedValueOnce({ nodegroups: [{ uuid: nodeGroupId }] });
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "pending" });
    expect(mock.read).toHaveBeenCalledTimes(4);
  });

  it.each([404, 403, 503])("does not infer removal from a failing child inventory (%i)", async (status) => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockRejectedValueOnce(new OpenStackRequestError(status, "private response"));
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: false, error: { retryable: status >= 500 } });
  });

  it("does not treat a malformed collection as empty", async () => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ clusters: [] });
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not claim standalone deletion when the parent goes missing during the read", async () => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ nodegroups: [] }).mockRejectedValueOnce(missing());
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "unverified" });
  });

  it("does not claim standalone deletion when the parent starts deleting during the read", async () => {
    mock.read.mockResolvedValueOnce(parent).mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ nodegroups: [] })
      .mockResolvedValueOnce({ ...parent, status: "DELETE_IN_PROGRESS" });
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "unverified" });
  });

  it("does not report a standalone failure from a concurrent parent deletion", async () => {
    mock.read.mockResolvedValueOnce(parent)
      .mockResolvedValueOnce({ ...group, status: "DELETE_FAILED" })
      .mockResolvedValueOnce({ ...parent, status: "DELETE_IN_PROGRESS" });
    await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
      .resolves.toMatchObject({ ok: true, data: "unverified" });
  });

  it.each([{ project_id: "another-project" }, { status: "DELETE_IN_PROGRESS" }, { status: null }])(
    "does not inspect a child when parent verification fails (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ ...parent, ...changes });
      await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
        .resolves.toMatchObject({ ok: true, data: "unverified" });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ project_id: "another-project" }, { cluster_id: siblingId }, { uuid: siblingId }])(
    "does not settle a child with contradictory identity (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce(parent)
        .mockResolvedValueOnce({ ...group, ...changes, status: "DELETE_FAILED" });
      await expect(getMagnumNodeGroupDeleteStatus(scope, groupReceipt))
        .resolves.toMatchObject({ ok: true, data: "unverified" });
      expect(mock.read).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ["DELETE_IN_PROGRESS", true, "pending"],
    ["UPDATE_FAILED", true, "pending"],
    ["DELETE_FAILED", true, "failed"],
    ["DELETE_FAILED", false, "pending"],
  ] as const)("checks exact child status %s without forwarding backend details", async (status, canVerifyFailure, data) => {
    mock.read.mockResolvedValueOnce(parent)
      .mockResolvedValueOnce({ nodegroup: { uuid: nodeGroupId, status, status_reason: "do-not-return" } })
      .mockResolvedValueOnce(parent);
    const result = await getMagnumNodeGroupDeleteStatus(scope, { ...groupReceipt, canVerifyFailure });
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
  });
});

describe("Magnum cluster deletion readback", () => {
  it.each([
    ["CREATE_COMPLETE", true, "pending"],
    ["CREATE_FAILED", true, "pending"],
    ["DELETE_IN_PROGRESS", true, "pending"],
    ["DELETE_COMPLETE", true, "pending"],
    ["DELETE_FAILED", true, "failed"],
    ["DELETE_FAILED", false, "pending"],
  ] as const)("reads %s with failure evidence %s as %s", async (status, canVerifyFailure, data) => {
    mock.read.mockResolvedValueOnce({
      cluster: { ...cluster, status, status_reason: "do-not-return", api_address: "do-not-return" },
    });
    const result = await getMagnumClusterDeleteStatus(scope, { clusterId, canVerifyFailure });
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/clusters/${clusterId}`, regionId: scope.regionId, errorMode: "throw",
    }));
  });

  it("confirms a missing detail only after all inventory pages omit the UUID", async () => {
    mock.read.mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ clusters: [{ uuid: otherId }], next: "https://not-the-catalog.invalid/" })
      .mockResolvedValueOnce({ clusters: [], next: null });
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .resolves.toMatchObject({ ok: true, data: "succeeded" });
    expect(mock.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/clusters?limit=100&sort_key=id&sort_dir=asc&marker=${otherId}`,
      errorMode: "throw",
    }));
  });

  it.each([
    [{ clusters: [{ uuid: clusterId }] }],
    [{ clusters: [{ uuid: "broken" }] }],
    [null],
    [{}],
  ])("does not confirm deletion from inconsistent inventory %j", async (page) => {
    mock.read.mockRejectedValueOnce(missing()).mockResolvedValueOnce(page);
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not treat a repeated pagination cursor as an end-of-list", async () => {
    mock.read.mockRejectedValueOnce(missing())
      .mockResolvedValue({ clusters: [{ uuid: otherId }], next: "has-more" });
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .resolves.toMatchObject({ ok: true, data: "pending" });
    expect(mock.read).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403, 404, 503])("does not use a failing inventory (%i) as evidence", async (status) => {
    mock.read.mockRejectedValueOnce(missing())
      .mockRejectedValueOnce(new OpenStackRequestError(status, "private response"));
    const result = await getMagnumClusterDeleteStatus(scope, receipt);
    expect(result).toMatchObject({ ok: false, error: { retryable: status >= 500 } });
    expect(JSON.stringify(result)).not.toContain("private response");
  });

  it.each([{ uuid: otherId }, { project_id: "another-project" }, { project_id: undefined }])(
    "does not settle a detail with conflicting identity (%j)",
    async (changes) => {
      mock.read.mockResolvedValueOnce({ ...cluster, ...changes, status: "DELETE_FAILED" });
      await expect(getMagnumClusterDeleteStatus(scope, receipt))
        .resolves.toMatchObject({ ok: true, data: "unverified" });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it("does not read Magnum for a malformed receipt, switched scope, or disabled service", async () => {
    await expect(getMagnumClusterDeleteStatus(scope, { ...receipt, clusterId: "name/path" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getMagnumClusterDeleteStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
