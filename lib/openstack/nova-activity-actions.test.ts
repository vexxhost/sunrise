import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mocks.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import { getNovaInstanceActivityRequest } from "./nova-activity-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "00000000-0000-4000-8000-00000000001a";
const otherId = "00000000-0000-4000-8000-00000000001b";
const requestId = `req-${otherId}`;
const target = { server: { id, tenant_id: scope.projectId } };
const action = {
  action: "stop",
  instance_uuid: id,
  request_id: requestId,
  user_id: null,
  project_id: null,
  start_time: "2026-01-01T00:00:00Z",
  message: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.enabled.mockReturnValue(true);
  mocks.request.mockResolvedValueOnce(target);
});

describe("exact Nova instance activity", () => {
  it("verifies ownership and reads a single request without listing or returning operator fields", async () => {
    const event = {
      event: "compute_stop_instance",
      result: "Success",
      start_time: null,
      finish_time: "2026-01-01T00:01:00Z",
      hostId: "obfuscated-host",
    };
    mocks.request.mockResolvedValueOnce({
      instanceAction: {
        ...action,
        events: [{ ...event, host: "internal-host", traceback: "internal trace", details: "raw details" }],
      },
    });

    const result = await getNovaInstanceActivityRequest(scope, id.toUpperCase(), requestId);
    expect(result.ok && result.data).toEqual({ ...action, events: [event] });
    expect(mocks.request.mock.calls.map(([request]) => request.path)).toEqual([
      `/servers/${id}`,
      `/servers/${id}/os-instance-actions/${requestId}`,
    ]);
    expect(mocks.request).toHaveBeenLastCalledWith(expect.objectContaining({ regionId: "RegionOne", apiVersion: "compute 2.79" }));
  });

  it("does not search a different project even if Nova returns a visible instance", async () => {
    mocks.request.mockReset().mockResolvedValue({ server: { id, tenant_id: "different-project" } });
    await expect(getNovaInstanceActivityRequest(scope, id, requestId)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it.each([{ ...action, request_id: `req-${id}` }, { ...action, instance_uuid: otherId }])(
    "does not display a response for a different request or instance",
    async (instanceAction) => {
      mocks.request.mockResolvedValueOnce({ instanceAction });
      await expect(getNovaInstanceActivityRequest(scope, id, requestId)).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    },
  );

  it.each([[404, "not-found"], [403, "permission-denied"], [503, "service-error"]] as const)(
    "distinguishes Nova response %s",
    async (status, code) => {
      mocks.request.mockRejectedValueOnce(new OpenStackRequestError(status, "Fixture error"));
      await expect(getNovaInstanceActivityRequest(scope, id, requestId)).resolves.toMatchObject({ ok: false, error: { code } });
    },
  );

  it("does not query Nova for invalid or stale scope requests", async () => {
    await expect(getNovaInstanceActivityRequest(scope, id, "arbitrary text")).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.guard).not.toHaveBeenCalled();
    mocks.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaInstanceActivityRequest(scope, id, requestId)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
