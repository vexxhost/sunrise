import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("@/lib/session", () => ({ getSession: async () => scope }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getBarbicanOrderStatus } from "./barbican-order-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const resultId = "3735a710-d548-4138-8bda-8a0a6037f67e";
const receipt = { id, type: "key" };
const order = {
  order_ref: `https://barbican.example.test/v1/orders/${id}`,
  type: "key",
  status: "ACTIVE",
  secret_ref: `https://barbican.example.test/v1/secrets/${resultId}`,
  sub_status_message: "private-backend-description",
  payload: "should-not-be-returned",
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Barbican generation order notifications", () => {
  it.each([
    [{}, "succeeded"],
    [{ type: "asymmetric", secret_ref: null, container_ref: `/v1/containers/${resultId}` }, "succeeded"],
    [{ status: "PENDING", secret_ref: null }, "pending"],
    [{ status: "ERROR", secret_ref: null }, "failed"],
    [{ status: "SUSPENDED" }, "unverified"],
    [{ status: "ACTIVE", secret_ref: null }, "unverified"],
    [{ secret_ref: "invalid-reference" }, "unverified"],
    [{ secret_ref: `/v1/containers/${resultId}` }, "unverified"],
    [{ type: "asymmetric", container_ref: null }, "unverified"],
    [{ type: "asymmetric", container_ref: `/v1/secrets/${resultId}` }, "unverified"],
  ] as const)("checks only the exact order metadata %#", async (changes, data) => {
    const returned = { ...order, ...changes };
    mock.read.mockResolvedValueOnce(returned);
    const result = await getBarbicanOrderStatus(scope, { id, type: returned.type });
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toMatch(/private-backend|should-not-be-returned|barbican\.example/);
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v1/orders/${id}`, regionId: scope.regionId,
      serviceType: "key-manager", apiVersion: "key-manager 1.1",
    }));
  });

  it.each([{ order_ref: `/v1/orders/${resultId}` }, { type: "asymmetric" }])(
    "does not settle a mismatched order (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ ...order, ...changes });
      await expect(getBarbicanOrderStatus(scope, receipt)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
    },
  );

  it.each([[404, true], [503, true], [403, false]] as const)(
    "handles unavailable status %s without asserting it failed",
    async (status, retryable) => {
      mock.read.mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getBarbicanOrderStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("does not read Barbican for invalid receipts, changed scope, or disabled Key Manager", async () => {
    await expect(getBarbicanOrderStatus(scope, { ...receipt, id: "invalid/route" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getBarbicanOrderStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getBarbicanOrderStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getBarbicanOrderStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
