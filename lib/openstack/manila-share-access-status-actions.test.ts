import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), share: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./manila-server", () => ({
  getShare: mock.share, MANILA_SERVICE: { serviceType: "sharev2", serviceName: "manila" },
}));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getManilaShareAccessStatus } from "./manila-share-access-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const shareId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const ruleId = "3735a710-d548-4138-8bda-8a0a6037f67e";
const grant = { action: "grant", shareId, ruleId };
const revoke = { ...grant, action: "revoke" };
const share = { id: shareId, project_id: "PROJECT-A" };
const rule = { id: ruleId, access_to: "private-client-identity", access_key: "private-synthetic-key" };

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
  mock.share.mockResolvedValue(share);
});

describe("Manila access rule notifications", () => {
  it.each([
    ["queued_to_apply", "pending"], ["applying", "pending"], ["active", "succeeded"],
    ["queued_to_deny", "pending"], ["error", "failed"],
  ] as const)("checks the exact grant rule in state %s without returning sensitive fields", async (state, data) => {
    mock.read.mockResolvedValue({ access_list: [{ ...rule, state }] });

    const result = await getManilaShareAccessStatus(scope, grant);
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toContain("private-");
    expect(mock.share).toHaveBeenCalledWith(shareId);
    expect(mock.read).toHaveBeenCalledWith(expect.objectContaining({
      path: `/project-a/share-access-rules?share_id=${shareId}`,
      regionId: "RegionOne", apiVersion: "2.51", apiVersionHeader: "X-OpenStack-Manila-API-Version", errorMode: "throw",
    }));
  });

  it("verifies revoke only after the rule disappears from the share's successful list", async () => {
    for (const state of ["active", "queued_to_deny", "denying", "error"]) {
      mock.read.mockResolvedValueOnce({ access_list: [{ ...rule, state }] });
      await expect(getManilaShareAccessStatus(scope, revoke)).resolves.toMatchObject({ ok: true, data: "pending" });
    }
    mock.read.mockResolvedValue({ access_list: [{ id: shareId, state: "active" }] });
    await expect(getManilaShareAccessStatus(scope, revoke)).resolves.toMatchObject({ ok: true, data: "succeeded" });
    await expect(getManilaShareAccessStatus(scope, grant)).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([
    { ...share, id: ruleId },
    { ...share, project_id: "other-project" },
    { ...share, project_id: undefined },
    { ...share, is_soft_deleted: true },
  ])("rejects a missing ownership or identity match before reading rules (%j)", async (value) => {
    mock.share.mockResolvedValue(value);

    await expect(getManilaShareAccessStatus(scope, revoke)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { access_list: { id: ruleId } },
    { access_list: [{ ...rule, share_id: ruleId, state: "active" }] },
  ])("does not mistake an invalid list for a removed rule (%j)", async (value) => {
    mock.read.mockResolvedValue(value);

    await expect(getManilaShareAccessStatus(scope, revoke)).resolves.toMatchObject({
      ok: false, error: { code: "invalid-response", retryable: false },
    });
  });

  it.each([[403, false], [404, true], [503, true]] as const)(
    "does not mistake HTTP %s for a removed rule",
    async (status, retryable) => {
      mock.read.mockRejectedValue(new OpenStackRequestError(status, "private-backend-response"));

      const result = await getManilaShareAccessStatus(scope, revoke);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private-");
    },
  );

  it("does not read Manila after invalid input, project changes, or a disabled service", async () => {
    await expect(getManilaShareAccessStatus(scope, { ...revoke, ruleId: "invalid" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getManilaShareAccessStatus(scope, grant))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getManilaShareAccessStatus(scope, grant))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.share).not.toHaveBeenCalled();
    expect(mock.read).not.toHaveBeenCalled();
  });
});
