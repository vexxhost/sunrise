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

import { getOctaviaLoadBalancerCreateStatus, getOctaviaLoadBalancerDeleteStatus } from "./octavia-load-balancer-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherId = "1901c75e-44ee-4e88-9763-99116fec51e8";

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Octavia load balancer creation status", () => {
  it.each([
    ["PENDING_CREATE", "ONLINE", "pending"],
    ["ACTIVE", "OFFLINE", "succeeded"],
    ["ERROR", "ONLINE", "failed"],
    ["PENDING_UPDATE", "ONLINE", "pending"],
  ])(
    "maps provisioning %s with operating %s to %s",
    async (provisioning, operating, expected) => {
      mock.read.mockResolvedValue({
        loadbalancer: {
          id,
          project_id: scope.projectId.toUpperCase(),
          provisioning_status: provisioning,
          operating_status: operating,
          vip_address: "192.0.2.1",
        },
      });
      const result = await getOctaviaLoadBalancerCreateStatus(
        scope,
        id.toUpperCase(),
      );
      expect(result).toMatchObject({ ok: true, data: expected, scope });
      expect(mock.read).toHaveBeenCalledExactlyOnceWith({
        serviceType: "load-balancer",
        serviceName: "octavia",
        path: `/v2/lbaas/loadbalancers/${id}`,
        regionId: scope.regionId,
        errorMode: "throw",
      });
      expect(JSON.stringify(result)).not.toContain("192.0.2.1");
    },
  );

  it.each([
    { id, project_id: "project-b" },
    { id },
    { id: "1901c75e-44ee-4e88-9763-99116fec51e8", project_id: scope.projectId },
  ])(
    "does not settle a response with an unverified owner or ID (%j)",
    async (identity) => {
      mock.read.mockResolvedValue({
        loadbalancer: { ...identity, provisioning_status: "ACTIVE" },
      });
      await expect(
        getOctaviaLoadBalancerCreateStatus(scope, id),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not read Octavia for an invalid ID, changed scope, or disabled service", async () => {
    await expect(
      getOctaviaLoadBalancerCreateStatus(scope, "bad"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(
      getOctaviaLoadBalancerCreateStatus(scope, id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValue(false);
    await expect(
      getOctaviaLoadBalancerCreateStatus(scope, id),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: false },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("does not treat a transient 404 as a provisioning failure", async () => {
    mock.read.mockRejectedValue(new OpenStackRequestError(404, "Not found"));
    await expect(
      getOctaviaLoadBalancerCreateStatus(scope, id),
    ).resolves.toMatchObject({
      ok: false,
      error: { retryable: true },
    });
  });

  it("preserves auth redirects", async () => {
    mock.read.mockImplementation(() => redirect("/auth/refresh"));
    await expect(
      getOctaviaLoadBalancerCreateStatus(scope, id),
    ).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});

describe("Octavia load balancer deletion status", () => {
  const check = () => getOctaviaLoadBalancerDeleteStatus(scope, id.toUpperCase());
  const record = { id, project_id: scope.projectId.toUpperCase() };
  const notFound = () => new OpenStackRequestError(404, "private upstream detail");
  const path = "/v2/lbaas/loadbalancers";

  it.each([
    ["PENDING_DELETE", "pending"],
    ["ACTIVE", "pending"],
    ["PENDING_UPDATE", "pending"],
    ["ERROR", "failed"],
    ["DELETED", "succeeded"],
  ])("maps provisioning %s to %s without using operating status", async (status, data) => {
    mock.read.mockResolvedValue({
      loadbalancer: { ...record, provisioning_status: status, operating_status: "ERROR", vip_address: "192.0.2.1" },
    });
    const result = await check();
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toContain("192.0.2.1");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith({
      serviceType: "load-balancer", serviceName: "octavia", regionId: scope.regionId, errorMode: "throw",
      path: `${path}/${id}?fields=id&fields=project_id&fields=provisioning_status`,
    });
  });

  it.each([{ id: otherId }, { project_id: null }, { project_id: "other-project" }])(
    "does not accept an error or removal from a mismatched load balancer (%j)", async (changes) => {
      mock.read.mockResolvedValue({ loadbalancer: { ...record, provisioning_status: "DELETED", ...changes } });
      await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
      expect(mock.read).toHaveBeenCalledTimes(1);
    },
  );

  it("uses a single project- and ID-filtered inventory after the detail returns 404", async () => {
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ loadbalancers: [] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: "succeeded" });
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `${path}?id=${id}&project_id=${scope.projectId}&fields=id&fields=project_id`,
      regionId: scope.regionId,
    }));
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("does not settle a detail 404 while the same owned load balancer is visible in the list", async () => {
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ loadbalancers: [record] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([
    { something_else: [] },
    { loadbalancers: [], loadbalancers_links: [{ rel: "next", href: "https://example.test/not-followed" }] },
    { loadbalancers: [{ ...record, id: otherId }] },
    { loadbalancers: [{ ...record, project_id: "other-project" }] },
    { loadbalancers: [record, record] },
  ])("does not trust an ambiguous or malformed inventory (%j)", async (inventory) => {
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce(inventory);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "invalid-response", retryable: false } });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, "permission-denied", false],
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [429, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not report success when the scoped inventory returns HTTP %s", async (status, code, retryable) => {
    mock.read.mockRejectedValueOnce(notFound()).mockRejectedValueOnce(new OpenStackRequestError(status, "private upstream detail"));
    const result = await check();
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream detail");
  });

  it("preserves scope guards, transport retries and auth redirects", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable", retryable: false } });
    expect(mock.read).not.toHaveBeenCalled();
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockRejectedValueOnce(notFound()).mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(check()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
