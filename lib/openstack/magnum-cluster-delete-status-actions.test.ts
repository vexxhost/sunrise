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

import { getMagnumClusterDeleteStatus } from "./magnum-cluster-delete-status-actions";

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
