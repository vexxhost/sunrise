import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./capabilities-server", () => ({ CINDER_BASELINE_MICROVERSION: "3.27" }));

import { getVolumeAttachmentStatus } from "./volume-attachment-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const serverId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherServerId = "3735a710-d548-4138-8bda-8a0a6037f67e";
const volumeId = "746e779a-751a-456b-a3e9-c883d734946f";
const requestId = `req-${serverId}`;
const receipt = { action: "attach", serverId, volumeId, requestId };
const server = { id: serverId, tenant_id: "PROJECT-A" };
const attachment = { server_id: serverId, volume_id: volumeId };
const volume = { id: volumeId, status: "in-use", "os-vol-tenant-attr:tenant_id": "project-a", attachments: [attachment] };
const finish = (event: string, result = "Success") => ({
  event, result, finish_time: "2026-01-01T00:00:00Z", traceback: "private-backend-description",
});
const activity = {
  action: "attach_volume", instance_uuid: serverId, request_id: requestId,
  project_id: "project-a", message: null, events: [finish("compute_attach_volume")],
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Nova and Cinder attachment notifications", () => {
  it.each([
    ["attach", "compute_attach_volume", "in-use", [attachment], "succeeded"],
    ["attach", "api_attach_volume", "in-use", [attachment], "succeeded"],
    ["attach", "compute_attach_volume", "attaching", [attachment], "pending"],
    ["attach", "compute_attach_volume", "in-use", [{ server_id: otherServerId }], "pending"],
    ["attach", "compute_attach_volume", "available", [], "pending"],
    ["detach", "api_detach_volume", "available", [], "succeeded"],
    ["detach", "compute_detach_volume", "in-use", [{ server_id: otherServerId }], "succeeded"],
    ["detach", "compute_detach_volume", "in-use", [attachment, { server_id: otherServerId }], "pending"],
    ["detach", "compute_detach_volume", "in-use", [{ server_id: null }], "pending"],
    ["detach", "compute_detach_volume", "in-use", [], "pending"],
    ["detach", "compute_detach_volume", "detaching", [], "pending"],
    ["detach", "compute_detach_volume", "available", [attachment], "pending"],
  ] as const)("%s via %s in %s verifies the specific instance mapping %#", async (action, event, status, attachments, data) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity, action: `${action}_volume`, events: [finish(event)] },
    }).mockResolvedValueOnce({ volume: { ...volume, status, attachments } });
    const result = await getVolumeAttachmentStatus(scope, { ...receipt, action });
    expect(result).toMatchObject({ ok: true, scope, data });
    expect(JSON.stringify(result)).not.toContain("private-backend-description");
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${serverId}/os-instance-actions/${requestId}`, serviceType: "compute",
    }));
    expect(mock.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/volumes/${volumeId}`, serviceType: "volumev3", regionId: scope.regionId,
    }));
  });

  it.each([
    { events: [] },
    { events: [finish("compute_stop_instance")] },
    { events: [{ ...finish("compute_attach_volume"), finish_time: null }] },
  ])("does not settle until the original attachment event has finished (%j)", async ({ events }) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity, events },
    });
    await expect(getVolumeAttachmentStatus(scope, receipt))
      .resolves.toMatchObject({ ok: true, data: "pending" });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("uses the exact failed Nova event rather than a generic volume error", async () => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity, events: [finish("compute_attach_volume", "Error")], message: "Error" },
    }).mockResolvedValueOnce({ volume: { ...volume, status: "available", attachments: [] } });
    await expect(getVolumeAttachmentStatus(scope, receipt))
      .resolves.toMatchObject({ ok: true, data: "failed" });
  });

  it.each([
    { action: "detach_volume" }, { instance_uuid: otherServerId },
    { request_id: `req-${otherServerId}` }, { project_id: "other-project" },
  ])("rejects mismatched Activity without reading Cinder (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({
      instanceAction: { ...activity, ...changes },
    });
    await expect(getVolumeAttachmentStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    { id: otherServerId }, { "os-vol-tenant-attr:tenant_id": "other-project" },
    { attachments: [{ ...attachment, volume_id: otherServerId }] },
  ])("rejects a mismatched volume or attachment (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity })
      .mockResolvedValueOnce({ volume: { ...volume, ...changes } });
    await expect(getVolumeAttachmentStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it("does not read Activity or Cinder for an unverified instance", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, tenant_id: "other-project" } });
    await expect(getVolumeAttachmentStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
    expect(mock.read).toHaveBeenCalledTimes(1);
  });

  it.each([[404, true], [503, true], [403, false]] as const)(
    "handles unavailable status %s without asserting it failed",
    async (status, retryable) => {
      mock.read.mockResolvedValueOnce({ server }).mockResolvedValueOnce({ instanceAction: activity })
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getVolumeAttachmentStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("does not call either service for invalid receipts, changed scope, or disabled services", async () => {
    await expect(getVolumeAttachmentStatus(scope, { ...receipt, requestId: "invalid/request" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getVolumeAttachmentStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    mock.enabled.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(getVolumeAttachmentStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "service-unavailable" },
    });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getVolumeAttachmentStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});
