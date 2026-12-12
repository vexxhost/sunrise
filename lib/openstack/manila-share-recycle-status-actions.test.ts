import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn(), support: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./manila-server", () => ({ MANILA_SERVICE: { serviceType: "sharev2", serviceName: "manila" } }));
vi.mock("./capabilities-server", () => ({ manilaRecycleBinSupport: mock.support }));

import { getManilaShareRecycleStatus } from "./manila-share-recycle-status-actions";

const scope = { projectId: "46c46c4d397f48728e0affe7c1fe5c40", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const share = { id, project_id: "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40", status: "available", is_soft_deleted: true };
const check = (action: "recycle" | "restore" = "recycle") =>
  getManilaShareRecycleStatus(scope, { id: id.toUpperCase(), action });

describe("Manila share recycle and restore readback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
    mock.support.mockResolvedValue({ status: "supported", requestedMicroversion: "2.69" });
  });

  it.each([
    ["recycle", true, "available", "succeeded"],
    ["restore", false, "available", "succeeded"],
    ["recycle", false, "available", "pending"],
    ["restore", true, "available", "pending"],
    ["recycle", true, "error", "succeeded"],
    ["restore", false, "error", "succeeded"],
    ["restore", true, "error", "pending"],
    ["restore", false, "extending", "pending"],
    ["recycle", true, "deleting", "unverified"],
    ["restore", false, "deleted", "unverified"],
    ["restore", false, "error_deleting", "unverified"],
  ] as const)("checks %s using the exact share flag %s and status %s", async (action, is_soft_deleted, status, data) => {
    mock.read.mockResolvedValue({ share: { ...share, status, is_soft_deleted, name: "private-name" } });
    const result = await check(action);
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("private-name");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith({
      serviceType: "sharev2", serviceName: "manila", regionId: scope.regionId,
      apiVersion: "2.69", apiVersionHeader: "X-OpenStack-Manila-API-Version",
      path: `/${scope.projectId}/shares/${id}`, errorMode: "throw",
    });
  });

  it.each([
    { id: "1901c75e-44ee-4e88-9763-99116fec51e8" },
    { project_id: "different-project" },
    { project_id: undefined },
    { is_soft_deleted: undefined },
    { is_soft_deleted: "false" },
  ])("never settles from a mismatched or incomplete detail (%j)", async (changes) => {
    mock.read.mockResolvedValue({ share: { ...share, ...changes } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it.each([
    [401, "permission-denied", false], [403, "permission-denied", false],
    [404, "service-unavailable", true], [503, "service-unavailable", true],
  ])("does not mistake HTTP %s for a share lifecycle outcome", async (status, code, retryable) => {
    mock.read.mockRejectedValue(new OpenStackRequestError(status, "private upstream error"));
    const result = await check("restore");
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream error");
  });

  it("requires a valid target, active scope, and supported microversion", async () => {
    await expect(getManilaShareRecycleStatus(scope, { id, action: "delete" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable", retryable: false } });
    expect(mock.support).not.toHaveBeenCalled();
    mock.support.mockResolvedValueOnce({ status: "unsupported" });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: false } });
    mock.support.mockResolvedValueOnce({ status: "unknown" });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries transport failures and preserves auth redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(check()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
