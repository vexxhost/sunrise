import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn(), discover: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./manila-server", () => ({ MANILA_SERVICE: { serviceType: "sharev2", serviceName: "manila" } }));
vi.mock("./capabilities-server", () => ({ discoverSharedFileSystemCapabilities: mock.discover }));

import { getManilaShareDeleteStatus } from "./manila-share-delete-status-actions";

const scope = { projectId: "46c46c4d397f48728e0affe7c1fe5c40", regionId: "RegionOne" };
const owner = "46C46C4D-397F-4872-8E0A-FFE7C1FE5C40";
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherId = "1901c75e-44ee-4e88-9763-99116fec51e8";
const root = `/${scope.projectId}/shares`;
const inventory = `${root}?all_tenants=0&limit=100&sort_key=id&sort_dir=asc`;
const capabilities = { discoveryStatus: "available", microversions: { minimum: "2.0", maximum: "2.91" } };
const notFound = () => new OpenStackRequestError(404, "private upstream detail");
const check = () => getManilaShareDeleteStatus(scope, id.toUpperCase());

describe("Manila share deletion readback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.guard.mockResolvedValue({ ok: true, context: { scope } });
    mock.enabled.mockReturnValue(true);
    mock.discover.mockResolvedValue(capabilities);
  });

  it.each([
    ["deleting", false, "pending"],
    ["deferred_deleting", false, "pending"],
    ["error", false, "pending"],
    ["deleted", true, "pending"],
    ["deleted", false, "succeeded"],
    ["error_deleting", false, "failed"],
    ["error_deferred_deleting", false, "failed"],
  ] as const)("checks exact owned share status %s (recycled: %s)", async (status, recycled, data) => {
    mock.read.mockResolvedValue({ share: { id, status, project_id: owner, is_soft_deleted: recycled, name: "private-name" } });
    const result = await check();
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("private-name");
    expect(mock.read).toHaveBeenCalledExactlyOnceWith({
      serviceType: "sharev2", serviceName: "manila", regionId: scope.regionId,
      apiVersion: "2.51", apiVersionHeader: "X-OpenStack-Manila-API-Version", path: `${root}/${id}`, errorMode: "throw",
    });
    expect(mock.discover).not.toHaveBeenCalled();
  });

  it.each([{ id: otherId }, { project_id: "another-project" }, { project_id: undefined }])(
    "does not settle a detail with mismatched or unknown identity (%j)", async (changes) => {
      mock.read.mockResolvedValue({ share: { id, status: "deleted", project_id: owner, ...changes } });
      await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
    },
  );

  it("verifies absence only after both project inventories finish, without following an upstream next URL", async () => {
    mock.read.mockRejectedValueOnce(notFound())
      .mockResolvedValueOnce({ shares: [{ id: otherId }], shares_links: [{ rel: "next", href: "https://example.test/do-not-follow" }] })
      .mockResolvedValueOnce({ shares: [] })
      .mockResolvedValueOnce({ shares: [] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: "succeeded" });
    expect(mock.read.mock.calls.map(([{ path, apiVersion }]) => [path, apiVersion])).toEqual([
      [`${root}/${id}`, "2.51"],
      [inventory, "2.51"],
      [`${inventory}&offset=1`, "2.51"],
      [`${inventory}&is_soft_deleted=true`, "2.69"],
    ]);
  });

  it.each(["active", "recycled"])("keeps a share in the %s inventory pending after a detail 404", async (list) => {
    mock.read.mockRejectedValueOnce(notFound());
    if (list === "recycled") mock.read.mockResolvedValueOnce({ shares: [] });
    mock.read.mockResolvedValueOnce({ shares: [{ id }] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: "pending" });
    if (list === "active") expect(mock.discover).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...capabilities, microversions: { minimum: "2.0", maximum: "2.68" } }, "succeeded"],
    [{ ...capabilities, configuredMicroversionMaximum: "2.68" }, "unverified"],
    [{ discoveryStatus: "unavailable" }, "pending"],
  ] as const)("uses the upstream maximum, not the configured ceiling, to rule out recycling (%j)", async (discovered, expected) => {
    mock.discover.mockResolvedValue(discovered);
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ shares: [] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: expected });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, "permission-denied", false],
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not confirm deletion when a recycle-bin read fails with HTTP %s", async (status, code, retryable) => {
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ shares: [] })
      .mockRejectedValueOnce(new OpenStackRequestError(status, "private upstream detail"));
    const result = await check();
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream detail");
  });

  it("does not confirm deletion from a malformed or incomplete inventory", async () => {
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ unrelated: [] });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: false } });
    mock.read.mockRejectedValueOnce(notFound()).mockResolvedValueOnce({ shares: [] })
      .mockResolvedValue({ shares: [{ id: otherId }] });
    await expect(check()).resolves.toMatchObject({ ok: true, data: "unverified" });
  });

  it("validates the target, guards scope and respects service policy before making a read", async () => {
    await expect(getManilaShareDeleteStatus(scope, "../shares")).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(check()).resolves.toMatchObject({ ok: false, error: { code: "service-unavailable", retryable: false } });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.discover).not.toHaveBeenCalled();
  });

  it("retries transport failures and preserves auth redirects", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackConnectionError(new Error("network error")));
    await expect(check()).resolves.toMatchObject({ ok: false, error: { retryable: true } });
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(check()).rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
