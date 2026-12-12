import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({ guard: vi.fn(), enabled: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));

import { getNovaLifecycleBatchStatus, getNovaLifecycleStatus } from "./nova-lifecycle-status-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "3735a710-d548-4138-8bda-8a0a6037f67d";
const otherId = "3735a710-d548-4138-8bda-8a0a6037f67e";
const requestId = `req-${id}`;
const receipt = { action: "shelve", id, requestId };
const server = {
  id, tenant_id: "PROJECT-A", status: "SHELVED",
  "OS-EXT-STS:task_state": null,
};
const finish = (event: string, result = "Success") => ({
  event, finish_time: "2026-01-01T00:00:00Z", result, traceback: "private-backend-detail",
});
const shelfEvent = finish("compute_shelve_instance");
const action = {
  action: "shelve", instance_uuid: id, project_id: "PROJECT-A",
  request_id: requestId, message: null, events: [shelfEvent],
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.enabled.mockReturnValue(true);
});

describe("Nova shelving notifications", () => {
  it.each([
    ["shelve", "SHELVED", "compute_shelve_instance"],
    ["shelve", "SHELVED_OFFLOADED", "compute_shelve_instance"],
    ["shelve", "SHELVED_OFFLOADED", "compute_shelve_offload_instance"],
    ["unshelve", "ACTIVE", "compute_start_instance"],
    ["unshelve", "ACTIVE", "compute_unshelve_instance"],
  ] as const)("verifies %s at %s with %s", async (kind, status, event) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status } })
      .mockResolvedValueOnce({ instanceAction: { ...action, action: kind, events: [finish(event)] } });
    const result = await getNovaLifecycleStatus(scope, { ...receipt, action: kind });
    expect(result).toMatchObject({ ok: true, data: "succeeded", scope });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
    expect(mock.read).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: `/servers/${id}` }));
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${id}/os-instance-actions/${requestId}`, apiVersion: "compute 2.79",
    }));
  });

  it.each([
    [{}, { events: undefined }, "pending"],
    [{ status: "ACTIVE" }, {}, "pending"],
    [{ "OS-EXT-STS:task_state": "shelving_offloading" }, {}, "pending"],
    [{}, { events: [{ ...shelfEvent, finish_time: null }], message: "Error" }, "pending"],
    [{}, { message: "Error", events: [finish("compute_shelve_instance", "Error")] }, "failed"],
    [{ status: "SHELVED_OFFLOADED" }, { events: [finish("schedule_instances", "Error")] }, "failed"],
    [{}, { message: "Error" }, "succeeded"],
    [{ status: "ERROR" }, { events: [], message: null }, "pending"],
    [{ status: "SOFT_DELETED" }, {}, "unverified"],
  ] as const)("only settles an identified terminal outcome %#", async (serverChanges, details, data) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, ...serverChanges } })
      .mockResolvedValueOnce({ instanceAction: { ...action, ...details } });
    await expect(getNovaLifecycleStatus(scope, receipt)).resolves.toMatchObject({ ok: true, data });
  });

  it("does not mistake successful scheduling for completion of an unshelve", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ACTIVE" } })
      .mockResolvedValueOnce({
        instanceAction: { ...action, action: "unshelve", events: [finish("schedule_instances")] },
      });
    await expect(getNovaLifecycleStatus(scope, { ...receipt, action: "unshelve" }))
      .resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it.each([
    { action: "unshelve" }, { request_id: `req-${otherId}` },
    { project_id: "other-project" }, { instance_uuid: otherId },
  ])("rejects a mismatched Activity response (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server })
      .mockResolvedValueOnce({ instanceAction: { ...action, ...changes } });
    await expect(getNovaLifecycleStatus(scope, receipt)).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it.each([{ tenant_id: "other-project" }, { id: otherId }])(
    "does not read Activity for a mismatched server (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ server: { ...server, ...changes } });
      await expect(getNovaLifecycleStatus(scope, receipt)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
      expect(mock.read).toHaveBeenCalledOnce();
    },
  );

  it.each([[404, true], [503, true], [403, false]] as const)(
    "handles unavailable Activity status %s without asserting it failed",
    async (status, retryable) => {
      mock.read.mockResolvedValueOnce({ server })
        .mockRejectedValueOnce(new OpenStackRequestError(status, "private service response"));
      const result = await getNovaLifecycleStatus(scope, receipt);
      expect(result).toMatchObject({ ok: false, error: { retryable } });
      expect(JSON.stringify(result)).not.toContain("private service response");
    },
  );

  it("does not read Nova for invalid receipts, changed scope, or disabled Compute", async () => {
    await expect(getNovaLifecycleStatus(scope, { ...receipt, requestId: "invalid/route" }))
      .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mock.guard).not.toHaveBeenCalled();
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaLifecycleStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mock.enabled.mockReturnValueOnce(false);
    await expect(getNovaLifecycleStatus(scope, receipt))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable" } });
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("preserves authentication redirects", async () => {
    mock.read.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(getNovaLifecycleStatus(scope, receipt))
      .rejects.toMatchObject({ digest: expect.stringContaining(";/auth/refresh;") });
  });
});

describe("Nova lifecycle batch readback", () => {
  const targets = Array.from({ length: 5 }, (_, index) => {
    const targetId = `b76bdc2b-5977-468a-8218-${String(index).padStart(12, "0")}`;
    return { id: targetId, requestId: `req-${targetId}` };
  });

  it("reports only terminal outcomes from the exact per-instance Activity receipt", async () => {
    mock.read.mockImplementation(async ({ path }) => {
      const target = targets.find(({ id }) => path.startsWith(`/servers/${id}`))!;
      const index = targets.indexOf(target);
      if (path === `/servers/${target.id}`) return {
        server: {
          ...server, id: target.id, status: "SHUTOFF",
          tenant_id: index === 3 ? "another-project" : "project-a",
        },
      };
      if (index === 4) throw new OpenStackRequestError(404, "private Nova error");
      return {
        instanceAction: {
          ...action, action: "stop", instance_uuid: target.id, request_id: target.requestId,
          events: index === 1 ? [] : [finish("compute_stop_instance", index === 2 ? "Error" : "Success")],
        },
      };
    });

    const result = await getNovaLifecycleBatchStatus(scope, { action: "stop", targets });

    expect(result).toMatchObject({
      ok: true, scope, data: [
        { ...targets[0], outcome: "succeeded" },
        { ...targets[2], outcome: "failed" },
        { ...targets[3], outcome: "unverified" },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(mock.guard).toHaveBeenCalledOnce();
    expect(mock.read).not.toHaveBeenCalledWith(expect.objectContaining({
      path: `/servers/${targets[3].id}/os-instance-actions/${targets[3].requestId}`,
    }));
    expect(mock.read).toHaveBeenCalledWith(expect.objectContaining({
      path: `/servers/${targets[0].id}/os-instance-actions/${targets[0].requestId}`,
      regionId: scope.regionId,
    }));
  });

  it("rejects empty or repeated targets, oversized batches and non-bulk actions", async () => {
    const bounded = Array.from({ length: 51 }, (_, index) => ({
      ...targets[0], id: `b76bdc2b-5977-468a-8218-${String(index).padStart(12, "0")}`,
    }));
    for (const receipt of [
      { action: "stop", targets: [] },
      { action: "start", targets: [targets[0], targets[0]] },
      { action: "stop", targets: bounded },
      { action: "rebuild", targets },
      { action: "stop", targets: [{ ...targets[0], requestId: "invalid" }] },
    ]) {
      await expect(getNovaLifecycleBatchStatus(scope, receipt))
        .resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    }
    expect(mock.guard).not.toHaveBeenCalled();
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("stops before any per-instance read if the active scope changed", async () => {
    mock.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaLifecycleBatchStatus(scope, { action: "reboot", targets }))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mock.read).not.toHaveBeenCalled();
  });
});

describe("Nova power action notifications", () => {
  const powerEvent = (kind: "start" | "stop" | "reboot", result = "Success") =>
    finish(`compute_${kind}_instance`, result);

  it.each([
    ["start", "ACTIVE", "succeeded"],
    ["start", "SHUTOFF", "pending"],
    ["stop", "SHUTOFF", "succeeded"],
    ["stop", "ACTIVE", "pending"],
    ["reboot", "ACTIVE", "succeeded"],
    ["reboot", "HARD_REBOOT", "pending"],
  ] as const)("checks the %s request with current state %s", async (kind, status, data) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status } }).mockResolvedValueOnce({
      instanceAction: { ...action, action: kind, events: [powerEvent(kind)] },
    });
    await expect(getNovaLifecycleStatus(scope, { ...receipt, action: kind }))
      .resolves.toMatchObject({ ok: true, data });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    { events: undefined },
    { events: [finish("compute_start_instance")] },
    { events: [{ ...powerEvent("reboot"), finish_time: null }] },
  ])("does not mistake an already-Active instance for a completed reboot (%j)", async (changes) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ACTIVE" } })
      .mockResolvedValueOnce({ instanceAction: { ...action, action: "reboot", ...changes } });
    await expect(getNovaLifecycleStatus(scope, { ...receipt, action: "reboot" }))
      .resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not use a previous successful reboot", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ACTIVE" } })
      .mockResolvedValueOnce({
        instanceAction: { ...action, action: "reboot", request_id: `req-${otherId}`, events: [powerEvent("reboot")] },
      });
    await expect(getNovaLifecycleStatus(scope, { ...receipt, action: "reboot" }))
      .resolves.toMatchObject({ ok: false, error: { code: "not-found", retryable: false } });
  });

  it("reports the matched compute failure once Nova has settled", async () => {
    const failed = { ...action, action: "stop", message: "Error", events: [powerEvent("stop", "Error")] };
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ACTIVE", "OS-EXT-STS:task_state": "powering-off" } })
      .mockResolvedValueOnce({ instanceAction: failed })
      .mockResolvedValueOnce({ server: { ...server, status: "ACTIVE" } })
      .mockResolvedValueOnce({ instanceAction: failed });
    const stop = { ...receipt, action: "stop" };
    await expect(getNovaLifecycleStatus(scope, stop)).resolves.toMatchObject({ ok: true, data: "pending" });
    const result = await getNovaLifecycleStatus(scope, stop);
    expect(result).toMatchObject({ ok: true, data: "failed" });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
  });
});

describe("Nova guest-state notifications", () => {
  const guestActions = [
    ["pause", "PAUSED", "ACTIVE"],
    ["unpause", "ACTIVE", "PAUSED"],
    ["suspend", "SUSPENDED", "ACTIVE"],
    ["resume", "ACTIVE", "SUSPENDED"],
  ] as const;

  it.each(guestActions)("confirms %s only from the completed compute event and %s", async (kind, settled, previous) => {
    const ref = { ...receipt, action: kind };
    const detail = { ...action, action: kind, events: [finish(`compute_${kind}_instance`)] };
    mock.read.mockResolvedValueOnce({ server: { ...server, status: previous } })
      .mockResolvedValueOnce({ instanceAction: detail })
      .mockResolvedValueOnce({ server: { ...server, status: settled } })
      .mockResolvedValueOnce({ instanceAction: { ...detail, events: [finish("compute_start_instance")] } })
      .mockResolvedValueOnce({ server: { ...server, status: settled } })
      .mockResolvedValueOnce({ instanceAction: detail });

    await expect(getNovaLifecycleStatus(scope, ref)).resolves.toMatchObject({ ok: true, data: "pending" });
    await expect(getNovaLifecycleStatus(scope, ref)).resolves.toMatchObject({ ok: true, data: "pending" });
    await expect(getNovaLifecycleStatus(scope, ref)).resolves.toMatchObject({ ok: true, data: "succeeded" });
  });

  it.each(guestActions)("keeps %s pending while Nova runs the action and reports an exact failure once settled", async (kind, _settled, previous) => {
    const ref = { ...receipt, action: kind };
    const failure = {
      ...action, action: kind, message: "Error",
      events: [finish(`compute_${kind}_instance`, "Error")],
    };
    mock.read.mockResolvedValueOnce({ server: { ...server, status: previous, "OS-EXT-STS:task_state": "working" } })
      .mockResolvedValueOnce({ instanceAction: failure })
      .mockResolvedValueOnce({ server: { ...server, status: previous } })
      .mockResolvedValueOnce({ instanceAction: failure });

    await expect(getNovaLifecycleStatus(scope, ref)).resolves.toMatchObject({ ok: true, data: "pending" });
    const result = await getNovaLifecycleStatus(scope, ref);
    expect(result).toMatchObject({ ok: true, data: "failed" });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
  });

  it.each(guestActions)("follows the same %s receipt in a batch", async (kind, settled) => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: settled } })
      .mockResolvedValueOnce({
        instanceAction: { ...action, action: kind, events: [finish(`compute_${kind}_instance`)] },
      });
    await expect(getNovaLifecycleBatchStatus(scope, { action: kind, targets: [{ id, requestId }] }))
      .resolves.toMatchObject({ ok: true, data: [{ id, requestId, outcome: "succeeded" }] });
  });
});

describe("Nova lock notifications", () => {
  const lockActions = [["lock", true], ["unlock", false]] as const;

  it.each(lockActions)("requires the completed %s API event and an explicit lock flag", async (kind, locked) => {
    const ref = { ...receipt, action: kind };
    const event = finish(`api_${kind}`);
    const detail = { ...action, action: kind, events: [event] };
    const changing = {
      ...server, status: "REBUILD", "OS-EXT-STS:task_state": "rebuilding",
      locked_reason: "private-lock-reason",
    };
    mock.read.mockResolvedValueOnce({ server: changing })
      .mockResolvedValueOnce({ instanceAction: detail })
      .mockResolvedValueOnce({ server: { ...changing, locked: !locked } })
      .mockResolvedValueOnce({ instanceAction: detail })
      .mockResolvedValueOnce({ server: { ...changing, locked } })
      .mockResolvedValueOnce({ instanceAction: { ...detail, events: [] } })
      .mockResolvedValueOnce({ server: { ...changing, locked } })
      .mockResolvedValueOnce({ instanceAction: { ...detail, events: [{ ...event, finish_time: null }] } })
      .mockResolvedValueOnce({ server: { ...changing, locked } })
      .mockResolvedValueOnce({ instanceAction: detail });

    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(getNovaLifecycleStatus(scope, ref)).resolves.toMatchObject({ ok: true, data: "pending" });
    }
    const result = await getNovaLifecycleStatus(scope, ref);
    expect(result).toMatchObject({ ok: true, data: "succeeded" });
    expect(JSON.stringify(result)).not.toContain("private-lock-reason");
  });

  it.each(lockActions)("reports a verified %s error to the batch tracker even during a compute task", async (kind, locked) => {
    mock.read.mockResolvedValueOnce({
      server: { ...server, locked: !locked, "OS-EXT-STS:task_state": "rebuilding" },
    }).mockResolvedValueOnce({
      instanceAction: { ...action, action: kind, events: [finish(`api_${kind}`, "Error")] },
    });

    const result = await getNovaLifecycleBatchStatus(scope, { action: kind, targets: [{ id, requestId }] });
    expect(result).toMatchObject({ ok: true, data: [{ id, requestId, outcome: "failed" }] });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
  });
});

describe("Nova deletion notifications", () => {
  const deletion = { ...receipt, action: "delete" };
  const termination = finish("compute_terminate_instance");
  const deletionDetail = { ...action, action: "delete", events: [termination] };

  it("verifies the exact successful Activity event after the server stops being visible", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Server not found"))
      .mockResolvedValueOnce({ instanceAction: deletionDetail });

    await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({
      ok: true, data: { state: "succeeded", permanentlyDeleted: true },
    });
    expect(mock.read).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/servers/${id}/os-instance-actions/${requestId}`, apiVersion: "compute 2.79",
    }));
  });

  it("reports permanent deletion only for the confirmed batch target", async () => {
    const otherRequest = `req-${otherId}`;
    mock.read.mockImplementation(async ({ path }) => {
      if (path === `/servers/${id}`)
        return { server: { ...server, status: "DELETED" } };
      if (path === `/servers/${otherId}`)
        throw new OpenStackRequestError(404, "Server not found");
      if (path === `/servers/${id}/os-instance-actions/${requestId}`)
        return { instanceAction: deletionDetail };
      return { instanceAction: {
        ...deletionDetail, instance_uuid: otherId, request_id: otherRequest,
        events: [finish("compute_soft_delete_instance")],
      } };
    });

    const result = await getNovaLifecycleBatchStatus(scope, {
      action: "delete", targets: [{ id, requestId }, { id: otherId, requestId: otherRequest }],
    });
    expect(result.ok && result.data).toEqual([
      { id, requestId, outcome: "succeeded", permanentlyDeleted: true },
      { id: otherId, requestId: otherRequest, outcome: "succeeded" },
    ]);
  });

  it.each(["compute_soft_delete_instance", "compute_terminate_instance"])(
    "keeps a visible soft-deleted server recoverable after %s", async (event) => {
      mock.read.mockResolvedValueOnce({ server: { ...server, status: "SOFT_DELETED" } })
        .mockResolvedValueOnce({ instanceAction: { ...deletionDetail, events: [finish(event)] } });

      await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({ ok: true, data: "succeeded" });
    },
  );

  it.each([
    { events: [] },
    { events: [finish("compute_confirm_resize")] },
    { events: [{ ...termination, finish_time: null }] },
  ])("does not treat a server 404 alone as completion [%#]", async ({ events }) => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Server not found"))
      .mockResolvedValueOnce({ instanceAction: { ...deletionDetail, events } });

    await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not finalize a completed event while the server is still visible and deleting", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, "OS-EXT-STS:task_state": "deleting" } })
      .mockResolvedValueOnce({ instanceAction: deletionDetail });

    await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({ ok: true, data: "pending" });
  });

  it("does not treat an unavailable Activity receipt as deletion success or failure", async () => {
    mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Server not found"))
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Activity not found"));

    await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({
      ok: false, error: { retryable: true },
    });
  });

  it.each([{ project_id: "other-project" }, { request_id: `req-${otherId}` }])(
    "rejects a mismatched Activity receipt after the server disappears (%j)", async (changes) => {
      mock.read.mockRejectedValueOnce(new OpenStackRequestError(404, "Server not found"))
        .mockResolvedValueOnce({ instanceAction: { ...deletionDetail, ...changes } });

      await expect(getNovaLifecycleStatus(scope, deletion)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
    },
  );

  it("propagates a confirmed deletion failure without returning backend details", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...server, status: "ERROR" } })
      .mockResolvedValueOnce({
        instanceAction: { ...deletionDetail, events: [finish("compute_terminate_instance", "Error")] },
      });
    const result = await getNovaLifecycleStatus(scope, deletion);
    expect(result).toMatchObject({ ok: true, data: "failed" });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
  });
});

describe("Nova rebuild notifications", () => {
  const imageId = "746e779a-751a-456b-a3e9-c883d734946f";
  const bootVolumeId = "746e779a-751a-456b-a3e9-c883d7349470";
  const rebuild = { ...receipt, action: "rebuild", imageId };
  const rebuildEvent = finish("compute_rebuild_instance");
  const rebuildAction = { ...action, action: "rebuild", events: [rebuildEvent] };
  const imageServer = { ...server, status: "ACTIVE", image: { id: imageId } };
  const volumeServer = {
    ...server, status: "SHUTOFF", image: "",
    "os-extended-volumes:volumes_attached": [{ id: bootVolumeId }],
  };
  const originalVolume = {
    id: bootVolumeId, status: "in-use", "os-vol-tenant-attr:tenant_id": scope.projectId,
    attachments: [{ volume_id: bootVolumeId, server_id: id }],
    volume_image_metadata: { image_id: imageId, image_name: "private-backend-description" },
  };

  it.each([
    [{}, {}, "succeeded"],
    [{ status: "SHUTOFF" }, {}, "succeeded"],
    [{ image: { id: otherId } }, {}, "pending"],
    [{ image: "" }, {}, "pending"],
    [{ "OS-EXT-STS:task_state": "rebuild_spawning" }, {}, "pending"],
    [{}, { events: [{ ...rebuildEvent, finish_time: null }] }, "pending"],
    [{}, { events: [finish("schedule_instances")] }, "pending"],
    [{ status: "ERROR" }, { message: "Error", events: [finish("compute_rebuild_instance", "Error")] }, "failed"],
    [{ status: "ERROR" }, { events: [] }, "pending"],
  ] as const)("checks the exact compute event and selected image without reading Cinder %#", async (changes, details, data) => {
    mock.read.mockResolvedValueOnce({ server: { ...imageServer, ...changes } })
      .mockResolvedValueOnce({ instanceAction: { ...rebuildAction, ...details } });
    const result = await getNovaLifecycleStatus(scope, rebuild);
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toContain("private-backend-detail");
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{}, "succeeded"],
    [{ "os-vol-tenant-attr:tenant_id": undefined }, "succeeded"],
    [{ volume_image_metadata: { image_id: otherId } }, "pending"],
    [{ volume_image_metadata: { image_id: null } }, "pending"],
    [{ status: "reimaging" }, "pending"],
    [{ attachments: [{ volume_id: bootVolumeId, server_id: otherId }] }, "pending"],
    [{ attachments: [{ volume_id: otherId, server_id: id }] }, "pending"],
  ] as const)("verifies boot volume identity, attachment, status and image %#", async (changes, data) => {
    mock.read.mockResolvedValueOnce({ server: volumeServer })
      .mockResolvedValueOnce({ instanceAction: rebuildAction })
      .mockResolvedValueOnce({ volume: { ...originalVolume, ...changes } });
    const result = await getNovaLifecycleStatus(scope, { ...rebuild, bootVolumeId });
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toContain("private-backend-description");
    expect(mock.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/volumes/${bootVolumeId}`, serviceType: "volumev3", regionId: scope.regionId,
    }));
  });

  it.each([{ id: otherId }, { "os-vol-tenant-attr:tenant_id": "other-project" }])(
    "rejects a boot volume whose identity does not match the receipt (%j)", async (changes) => {
      mock.read.mockResolvedValueOnce({ server: volumeServer }).mockResolvedValueOnce({ instanceAction: rebuildAction })
        .mockResolvedValueOnce({ volume: { ...originalVolume, ...changes } });
      await expect(getNovaLifecycleStatus(scope, { ...rebuild, bootVolumeId })).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not read a boot volume that Nova no longer lists on the instance", async () => {
    mock.read.mockResolvedValueOnce({
      server: { ...volumeServer, "os-extended-volumes:volumes_attached": [{ id: otherId }] },
    }).mockResolvedValueOnce({ instanceAction: rebuildAction });
    await expect(getNovaLifecycleStatus(scope, { ...rebuild, bootVolumeId }))
      .resolves.toMatchObject({ ok: true, data: "pending" });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("reports a confirmed rebuild failure without needing Cinder completion", async () => {
    mock.read.mockResolvedValueOnce({ server: { ...volumeServer, status: "ERROR" } })
      .mockResolvedValueOnce({
        instanceAction: { ...rebuildAction, message: "Error", events: [finish("compute_rebuild_instance", "Error")] },
      });
    await expect(getNovaLifecycleStatus(scope, { ...rebuild, bootVolumeId }))
      .resolves.toMatchObject({ ok: true, data: "failed" });
    expect(mock.read).toHaveBeenCalledTimes(2);
  });

  it("does not read either service when Block Storage is disabled for a boot volume receipt", async () => {
    mock.enabled.mockImplementation((_policy, service) => service !== "volume");
    await expect(getNovaLifecycleStatus(scope, { ...rebuild, bootVolumeId }))
      .resolves.toMatchObject({ ok: false, error: { code: "service-unavailable", retryable: false } });
    expect(mock.read).not.toHaveBeenCalled();
  });
});
