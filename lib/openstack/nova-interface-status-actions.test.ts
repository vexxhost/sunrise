import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getNovaInterfaceStatus } from "./nova-interface-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const serverId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const portId = "746e779a-751a-456b-a3e9-c883d734946f";
const otherId = "746e779a-751a-456b-a3e9-c883d734946e";
const requestId = `req-${portId}`;
const receipt = { action: "attach", serverId, ports: [{ portId, requestId }] };
const server = { id: serverId, tenant_id: "PROJECT-A", status: "SHUTOFF" };
const finish = (event: string, result = "Success") => ({
  event, result, finish_time: "2026-01-01T00:00:00Z", traceback: "private-backend-description",
});
const activity = (action: string, id = requestId) => ({
  action: `${action}_interface`, instance_uuid: serverId, request_id: id,
  project_id: "project-a", message: null, events: [finish(`compute_${action}_interface`)],
});
const interfaces = (...ports: string[]) => ({
  interfaceAttachments: ports.map((port_id) => ({ port_id })),
});

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Nova interface change readback", () => {
  it.each([
    ["attach", [portId], "succeeded"],
    ["attach", [otherId], "pending"],
    ["detach", [], "succeeded"],
    ["detach", [otherId], "succeeded"],
    ["detach", [portId, otherId], "pending"],
  ] as const)("checks the exact port after %s with ports %j", async (action, currentPorts, data) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity(action) })
      .mockResolvedValueOnce(interfaces(...currentPorts));
    const result = await getNovaInterfaceStatus(scope, { ...receipt, action });
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("private-backend-description");
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${serverId}/os-instance-actions/${requestId}`, serviceType: "compute", regionId: "RegionOne",
    }));
    expect(mock.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/servers/${serverId}/os-interface`,
    }));
  });

  it.each([
    { events: [] }, { events: [finish("compute_attach_interface")] },
    { events: [{ ...finish("compute_detach_interface"), finish_time: null }] },
  ])("keeps a detach pending until its matching event finishes (%j)", async ({ events }) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity("detach"), events },
    });
    await expect(getNovaInterfaceStatus(scope, { ...receipt, action: "detach" }))
      .resolves.toMatchObject({ ok: true, data: "pending" });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("uses the matching Nova failure without returning private error details", async () => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity("detach"), events: [finish("compute_detach_interface", "Error")] },
    });
    const result = await getNovaInterfaceStatus(scope, { ...receipt, action: "detach" });
    expect(result).toMatchObject({ ok: true, data: "failed" });
    expect(JSON.stringify(result)).not.toContain("private-backend-description");
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    { action: "attach_volume" }, { instance_uuid: otherId }, { request_id: `req-${otherId}` },
    { project_id: "different-project" },
  ])("rejects mismatched Activity (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity("attach"), ...changes },
    });
    await expect(getNovaInterfaceStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    { id: otherId }, { tenant_id: "different-project" }, { status: "SOFT_DELETED" },
  ])("does not read Activity for an unverified instance (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, ...changes } });
    await expect(getNovaInterfaceStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found" },
    });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([[404, true], [503, true], [403, false]] as const)(
    "does not equate unreadable interface list (%s) with detachment",
    async (status, retryable) => {
      mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity("detach") })
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getNovaInterfaceStatus(scope, { ...receipt, action: "detach" });
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("rejects a malformed interface list rather than asserting the port is absent", async () => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity("detach") })
      .mockResolvedValueOnce({ interfaceAttachments: [{}] });
    await expect(getNovaInterfaceStatus(scope, { ...receipt, action: "detach" }))
      .resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
  });

  it.each([
    ["Success", [], "succeeded"],
    ["Success", [otherId], "pending"],
    ["Error", [], "failed"],
  ] as const)("checks both accepted detachments as a group (%s / %j)", async (otherResult, currentPorts, data) => {
    const otherRequest = `req-${otherId}`;
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity("detach") })
      .mockResolvedValueOnce({ instanceAction: {
        ...activity("detach", otherRequest), events: [finish("compute_detach_interface", otherResult)],
      } }).mockResolvedValueOnce(interfaces(...currentPorts));
    await expect(getNovaInterfaceStatus(scope, {
      ...receipt, action: "detach", ports: [...receipt.ports, { portId: otherId, requestId: otherRequest }],
    })).resolves.toMatchObject({ ok: true, data });
    expect(mock.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/servers/${serverId}/os-instance-actions/${otherRequest}`,
    }));
  });

  it("does not query Nova outside the active scope or with invalid receipts", async () => {
    await expect(getNovaInterfaceStatus(scope, {
      ...receipt, ports: [{ portId, requestId: "invalid/request" }],
    })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    await expect(getNovaInterfaceStatus(scope, {
      ...receipt, action: "detach", ports: [...receipt.ports, { portId: otherId, requestId }],
    })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaInterfaceStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getNovaInterfaceStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable" },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getNovaInterfaceStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
