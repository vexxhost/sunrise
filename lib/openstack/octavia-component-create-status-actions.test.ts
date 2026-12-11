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

import { getOctaviaComponentCreateStatus } from "./octavia-component-create-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const loadBalancerId = "1901c75e-44ee-4e88-9763-99116fec51e8";
const otherId = "99d00d5c-59d1-4efa-bb61-3941f75d260b";

describe.each([
  ["octavia-listener-create", "listener"],
  ["octavia-pool-create", "pool"],
] as const)("%s readback", (kind, resource) => {
  const component = {
    id,
    project_id: "PROJECT-A",
    loadbalancers: [{ id: loadBalancerId }],
    provisioning_status: "ACTIVE",
    operating_status: "OFFLINE",
    tls_container_ref: "private-tls-reference",
  };
  const status = () => getOctaviaComponentCreateStatus(scope, kind, id.toUpperCase(), loadBalancerId);

  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
  });

  it.each([
    ["PENDING_CREATE", "pending"],
    ["PENDING_UPDATE", "pending"],
    ["ACTIVE", "succeeded"],
    ["ERROR", "failed"],
    ["PENDING_DELETE", "unverified"],
    ["DELETED", "unverified"],
  ])("maps provisioning %s to %s without using operating status", async (provisioning_status, expected) => {
    mock.read.mockResolvedValue({ [resource]: { ...component, provisioning_status } });
    const result = await status();
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private-tls-reference");
    expect(mock.guard).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mock.enabled).toHaveBeenCalledExactlyOnceWith({}, "load-balancer", scope.regionId);
    expect(mock.read).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "load-balancer",
      serviceName: "octavia",
      path: `/v2/lbaas/${resource}s/${id}?fields=id&fields=project_id&fields=loadbalancers&fields=provisioning_status`,
      errorMode: "throw",
    });
  });

  it.each([
    { id: otherId },
    { loadbalancers: [{ id: otherId }] },
    { loadbalancers: [{ id: loadBalancerId }, { id: otherId }] },
    { loadbalancers: [] },
    { project_id: "another-project" },
    { project_id: undefined },
  ])("does not settle without verified identity and scope (%j)", async (changes) => {
    mock.read.mockResolvedValue({ [resource]: { ...component, ...changes } });
    await expect(status()).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it.each([
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [429, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not mistake HTTP %s for provisioning failure", async (httpStatus, code, retryable) => {
    mock.read.mockRejectedValue(new OpenStackRequestError(httpStatus, "private upstream failure"));
    const result = await status();
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream failure");
  });

  it("does not read Octavia after invalid input, changed scope, or disabled service", async () => {
    await expect(getOctaviaComponentCreateStatus(scope, "unsupported", id, loadBalancerId))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(getOctaviaComponentCreateStatus(scope, kind, id, "invalid"))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({
      ok: false, result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(status()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValue(false);
    await expect(status()).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable", retryable: false },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("retries network errors and preserves auth redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("unreachable")));
    await expect(status()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(status()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
