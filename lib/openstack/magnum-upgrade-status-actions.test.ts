import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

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

import { getMagnumUpgradeStatus } from "./magnum-upgrade-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const clusterId = "746e779a-751a-456b-a3e9-c883d734946f";
const previousTemplateId = "98c8442b-daf3-4f04-80ef-f1983cbca515";
const targetTemplateId = "3e1cbb0f-6aea-4a7d-a09b-bcdf74ee8b7b";
const newerTemplateId = "8806efa2-3005-4cfc-b681-6d3e2f5afce4";
const receipt = { clusterId, previousTemplateId, targetTemplateId };
const cluster = { uuid: clusterId, project_id: "PROJECTA" };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Magnum cluster upgrade readback", () => {
  it.each([
    [previousTemplateId, "UPDATE_COMPLETE", "pending"],
    [previousTemplateId, "UPDATE_FAILED", "pending"],
    [targetTemplateId, "UPDATE_IN_PROGRESS", "pending"],
    [targetTemplateId, "CREATE_COMPLETE", "pending"],
    [targetTemplateId, "UPDATE_COMPLETE", "succeeded"],
    [targetTemplateId, "UPDATE_FAILED", "failed"],
    [targetTemplateId, "DELETE_IN_PROGRESS", "unverified"],
    [newerTemplateId, "UPDATE_COMPLETE", "unverified"],
    [undefined, "UPDATE_COMPLETE", "unverified"],
  ] as const)("reads template %s at %s as %s", async (templateId, status, data) => {
    mock.read.mockResolvedValueOnce({
      cluster: {
        ...cluster, cluster_template_id: templateId, status,
        status_reason: "do-not-return", api_address: "do-not-return",
        health_status: "UNHEALTHY", health_status_reason: "do-not-return",
      },
    });
    const result = await getMagnumUpgradeStatus(scope, receipt);
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      serviceType: "container-infra", regionId: scope.regionId,
      path: `/clusters/${clusterId}`, errorMode: "throw",
    }));
  });

  it.each([{ uuid: newerTemplateId }, { project_id: "another-project" }, { project_id: undefined }])(
    "does not settle a detail with conflicting identity (%j)",
    async (changes) => {
      mock.read.mockResolvedValueOnce({ ...cluster, ...changes, cluster_template_id: targetTemplateId, status: "UPDATE_COMPLETE" });
      await expect(getMagnumUpgradeStatus(scope, receipt))
        .resolves.toMatchObject({ ok: true, data: "unverified" });
    },
  );

  it.each([[401, false], [403, false], [404, false], [429, true], [503, true]] as const)(
    "does not invent an upgrade result from HTTP %i", async (status, retryable) => {
      mock.read.mockRejectedValueOnce(new OpenStackRequestError(status, "private response"));
      const result = await getMagnumUpgradeStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private response");
    },
  );

  it("retries network failures and preserves authentication redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(getMagnumUpgradeStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getMagnumUpgradeStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });

  it("does not read Magnum for a malformed receipt, switched scope, or disabled service", async () => {
    await expect(getMagnumUpgradeStatus(scope, { ...receipt, previousTemplateId: targetTemplateId }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getMagnumUpgradeStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getMagnumUpgradeStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });
});
