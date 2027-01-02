import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executeOpenStackMutation: vi.fn(),
  openstackRequest: vi.fn(),
  getNovaBootSnapshot: vi.fn(),
  getNovaBootVolume: vi.fn(),
  getNovaServerGroup: vi.fn(),
  guard: vi.fn(),
  getGlanceImageChoice: vi.fn(),
  imageEnabled: vi.fn(),
  rebuildTarget: vi.fn(),
  discoverComputeCapabilities: vi.fn(),
}));

vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/openstack/nova-rebuild-target", () => ({
  readNovaRebuildTarget: mocks.rebuildTarget,
}));
vi.mock("@/lib/openstack/capabilities-server", () => ({
  discoverComputeCapabilities: mocks.discoverComputeCapabilities,
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({
  isServiceEnabled: mocks.imageEnabled,
}));
vi.mock("@/lib/openstack/glance-image-picker-actions", () => ({
  getGlanceImageChoice: mocks.getGlanceImageChoice,
}));
vi.mock("@/lib/openstack/nova-launch-snapshot-actions", () => ({
  getNovaBootSnapshotAction: mocks.getNovaBootSnapshot,
}));
vi.mock("@/lib/openstack/nova-launch-volume-actions", () => ({
  getNovaBootVolumeAction: mocks.getNovaBootVolume,
}));
vi.mock("@/lib/openstack/nova-server-group-actions", () => ({
  getNovaServerGroup: mocks.getNovaServerGroup,
}));

import {
  addServerSecurityGroupAction,
  attachNetworkInterfaceAction,
  attachPortAction,
  createKeypairAction,
  createServerAction,
  deleteServerAction,
  deleteKeypairAction,
  detachPortAction,
  getServerConsoleOutputAction,
  rebuildServerAction,
  replaceServerMetadataAction,
  removeServerSecurityGroupAction,
  runServerResizeAction,
  runServerLifecycleAction,
} from "@/lib/openstack/nova-actions";
import { MAX_NOVA_USER_DATA_BYTES } from "@/lib/openstack/nova-launch";
import {
  OpenStackRequestError,
  OpenStackResponseTooLargeError,
} from "@/lib/openstack/request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const networkId = "00000000-0000-4000-8000-000000000001";
const securityGroupId = "00000000-0000-4000-8000-000000000002";
const snapshotId = "00000000-0000-4000-8000-000000000003";
const imageId = "00000000-0000-4000-8000-00000000000a";
const serverGroupId = "00000000-0000-4000-8000-00000000001a";
const serverId = "00000000-0000-4000-8000-00000000000b";
const portId = "00000000-0000-4000-8000-00000000000d";
const otherPortId = "00000000-0000-4000-8000-00000000000e";
const launchPort = {
  id: portId,
  project_id: scope.projectId,
  status: "DOWN",
  device_id: "",
  device_owner: "",
};
const bootVolumeId = "00000000-0000-4000-8000-00000000000c";
const bootVolume = { id: bootVolumeId, name: "root", size: 2 };
const lifecycleTarget = {
  id: serverId,
  tenant_id: scope.projectId,
  status: "ACTIVE",
  locked: false,
  "OS-EXT-STS:task_state": null,
};
const resizeReviewedAt = "2026-12-29T11:00:00Z";
const resizeStart = { kind: "start", flavorRef: "flavor-b", reviewedUpdatedAt: resizeReviewedAt } as const;
const snapshotLaunch = {
  name: "recovered-server",
  networks: { mode: "none" as const },
  flavorRef: "m1.small",
  bootSource: "volume-snapshot" as const,
  snapshotRef: snapshotId,
  volumeSize: 10,
};
const imageLaunch = {
  name: "launch-test",
  flavorRef: "m1.small",
  bootSource: "image" as const,
  imageRef: imageId,
};
const computeCapabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "2.1", maximum: "2.100" },
};
const volumeLaunch = {
  name: "recovered-server",
  networks: { mode: "none" as const },
  flavorRef: "m1.small",
  bootSource: "volume" as const,
  volumeRef: bootVolumeId,
};

describe("Nova mutation actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeOpenStackMutation.mockImplementation(async (options) => ({
      ok: true,
      status: "success",
      data: null,
      message: options.successMessage,
      scope,
    }));
    mocks.openstackRequest.mockResolvedValue({ output: "boot complete" });
    mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
    mocks.imageEnabled.mockReturnValue(true);
    mocks.discoverComputeCapabilities.mockResolvedValue(computeCapabilities);
    mocks.getGlanceImageChoice.mockResolvedValue({ id: imageId });
    mocks.rebuildTarget.mockResolvedValue({
      ok: true,
      scope,
      data: { apiVersion: "compute 2.79", instanceName: "server-name" },
    });
    mocks.getNovaBootSnapshot.mockResolvedValue({
      ok: true,
      data: { id: snapshotId, size: 8 },
    });
    mocks.getNovaBootVolume.mockResolvedValue({ ok: true, data: bootVolume });
    mocks.getNovaServerGroup.mockResolvedValue({
      ok: true,
      data: { id: serverGroupId },
    });
  });

  it("keeps the existing launch microversion and API defaults without a hostname", async () => {
    await createServerAction(scope, {
      ...imageLaunch,
      networks: { mode: "none" },
    });
    expect(mocks.discoverComputeCapabilities).not.toHaveBeenCalled();
    const request = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(request.apiVersion).toBe("compute 2.79");
    expect(request.body.server).not.toHaveProperty("hostname");
  });

  it.each([
    [1, serverId],
    [2, undefined],
  ])(
    "returns only a trackable instance ID for a launch count of %i",
    async (count, instanceId) => {
      await createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "none" },
        count,
      });
      const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
      expect(
        transform({ server: { id: serverId, adminPass: "omit" } }),
      ).toEqual({ instanceId });
    },
  );

  it("requests and returns a native reservation receipt for a tracked launch batch", async () => {
    await createServerAction(scope, {
      ...imageLaunch,
      networks: { mode: "none" },
      count: 5,
    });
    const [{ body, transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(body.server).toMatchObject({
      min_count: 5,
      max_count: 5,
      return_reservation_id: true,
    });
    expect(transform({ reservation_id: "r-abcdef12", adminPass: "omit" }))
      .toEqual({ reservationId: "r-abcdef12" });
    expect(transform({ reservation_id: "not-a-reservation" }))
      .toEqual({ reservationId: undefined });
  });

  it.each([
    [" web-01 ", "web-01", "2.90"],
    ["web-01.example.org", "web-01.example.org", "2.94"],
    ["x", "x", "2.94"],
  ])(
    "launches with input %s as hostname %s using Nova %s",
    async (input, hostname, version) => {
      await createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "none" },
        hostname: input,
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          apiVersion: `compute ${version}`,
          body: {
            server: expect.objectContaining({
              name: imageLaunch.name,
              hostname,
            }),
          },
        }),
      );
    },
  );

  it.each([
    ["web-01", 2],
    [`${"a".repeat(64)}.example.org`, 1],
    ["web..example.org", 1],
    ["-web.example.org", 1],
    ["web.example.org.", 1],
    ["web_01", 1],
  ])(
    "rejects invalid launch hostname or count (%s, %i) before reading resources",
    async (hostname, count) => {
      await expect(
        createServerAction(scope, {
          ...imageLaunch,
          networks: { mode: "none" },
          hostname,
          count,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.discoverComputeCapabilities).not.toHaveBeenCalled();
      expect(mocks.getGlanceImageChoice).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ ...computeCapabilities, configuredMicroversionMaximum: "2.93" }, false],
    [
      {
        ...computeCapabilities,
        microversions: { minimum: "2.1", maximum: "2.93" },
      },
      false,
    ],
    [{ discoveryStatus: "unavailable" }, true],
  ])(
    "does not silently drop an unsupported or unverified FQDN (%o)",
    async (capabilities, retryable) => {
      mocks.discoverComputeCapabilities.mockResolvedValue(capabilities);
      await expect(
        createServerAction(scope, {
          ...imageLaunch,
          networks: { mode: "none" },
          hostname: "web-01.example.org",
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable", retryable },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("verifies the chosen group before sending one top-level Nova group hint", async () => {
    await createServerAction(scope, {
      ...imageLaunch,
      networks: { mode: "none" },
      count: 2,
      serverGroupId: serverGroupId.toUpperCase(),
    });

    expect(mocks.getNovaServerGroup).toHaveBeenCalledExactlyOnceWith(
      scope,
      serverGroupId,
    );
    expect(mocks.getNovaServerGroup).toHaveBeenCalledBefore(
      mocks.executeOpenStackMutation,
    );
    const [{ body, invalidates }] =
      mocks.executeOpenStackMutation.mock.calls[0];
    expect(body["os:scheduler_hints"]).toEqual({ group: serverGroupId });
    expect(body.server).not.toHaveProperty("serverGroupId");
    expect(body.server).not.toHaveProperty("os:scheduler_hints");
    expect(body.server).toMatchObject({ min_count: 2, max_count: 2 });
    expect(invalidates).toEqual(
      expect.arrayContaining([
        "/compute/server-groups",
        `/compute/server-groups/${serverGroupId}`,
      ]),
    );
  });

  it("does not accept raw scheduler hints or read groups for ungrouped launches", async () => {
    const input = {
      ...imageLaunch,
      networks: { mode: "none" as const },
      "os:scheduler_hints": { group: serverGroupId },
    };
    await createServerAction(scope, input);
    expect(mocks.getNovaServerGroup).not.toHaveBeenCalled();
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body,
    ).not.toHaveProperty("os:scheduler_hints");
  });

  it("does not submit to Nova if the selected group is deleted or unavailable to this project", async () => {
    const failure = { ok: false, error: { code: "not-found" } };
    mocks.getNovaServerGroup.mockResolvedValueOnce(failure);
    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "none" },
        serverGroupId,
      }),
    ).resolves.toEqual(failure);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects malformed group IDs without looking up a group or creating an instance", async () => {
    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "none" },
        serverGroupId: "workers",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.getNovaServerGroup).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("encodes launch user data on the server and narrows the Nova body", async () => {
    await createServerAction(scope, {
      name: "web-1",
      description: "Frontend workload",
      count: 3,
      flavorRef: "m1.small",
      bootSource: "image",
      imageRef: imageId,
      networks: { mode: "selected", ids: [networkId] },
      securityGroupIds: [securityGroupId],
      metadata: { role: "web" },
      userData: "#cloud-config\npackages: []",
      configDrive: true,
      unexpected: "ignored",
    } as never);

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          server: expect.objectContaining({
            name: "web-1",
            description: "Frontend workload",
            flavorRef: "m1.small",
            imageRef: imageId,
            networks: [{ uuid: networkId }],
            security_groups: [{ name: securityGroupId }],
            metadata: { role: "web" },
            user_data: Buffer.from(
              "#cloud-config\npackages: []",
              "utf8",
            ).toString("base64"),
            config_drive: true,
            min_count: 3,
            max_count: 3,
          }),
        },
      }),
    );
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body.server.unexpected,
    ).toBeUndefined();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        successMessage: "3 instances are being created.",
      }),
    );
  });

  it.each(["auto", "none"] as const)(
    "sends the explicit Nova %s network value",
    async (mode) => {
      await createServerAction(scope, { ...imageLaunch, networks: { mode } });
      const body = mocks.executeOpenStackMutation.mock.calls[0][0].body.server;
      expect(body.networks).toBe(mode);
      expect(body.security_groups).toBeUndefined();
    },
  );

  it.each([
    {},
    { networks: { mode: "selected", ids: [] } },
    { networks: { mode: "selected", ids: [networkId, networkId] } },
    { networks: { mode: "selected", ids: ["not-a-uuid"] } },
    { networks: { mode: "auto", ids: [networkId] } },
    { networks: { mode: "none" }, securityGroupIds: [securityGroupId] },
    { networks: { mode: "auto" }, securityGroupIds: ["default"] },
    { networks: { mode: "ports", ids: [] } },
    { networks: { mode: "ports", ids: [portId, portId.toUpperCase()] } },
    { networks: { mode: "ports", ids: [portId] }, count: 2 },
    {
      networks: { mode: "ports", ids: [portId] },
      securityGroupIds: [securityGroupId],
    },
    { networks: { mode: "ports", ids: [portId], networkIds: [networkId] } },
  ])(
    "rejects invalid network and security group combinations: %j",
    async (input) => {
      expect(
        await createServerAction(scope, { ...imageLaunch, ...input } as never),
      ).toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("verifies the selected port identities and sends only the ordered Nova port IDs", async () => {
    mocks.openstackRequest.mockResolvedValue({
      ports: [launchPort, { ...launchPort, id: otherPortId }],
    });

    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "ports", ids: [otherPortId, portId] },
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/v2.0/ports?project_id=project-a&id=${otherPortId}&id=${portId}`,
        serviceType: "network",
        serviceName: "neutron",
        regionId: "RegionOne",
      }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/servers",
        body: {
          server: expect.objectContaining({
            networks: [{ port: otherPortId }, { port: portId }],
            security_groups: undefined,
            min_count: 1,
            max_count: 1,
          }),
        },
      }),
    );
  });

  it.each(
    [
      [],
      [{ ...launchPort, id: otherPortId }],
      [{ ...launchPort, project_id: "another-project" }],
      [{ ...launchPort, device_id: serverId }],
      [{ ...launchPort, device_owner: "network:router_interface" }],
      [{ ...launchPort, status: "ACTIVE" }],
    ].map((ports) => ({ ports })),
  )(
    "rejects a missing, bound, or cross-project pre-existing port: %j",
    async (response) => {
      mocks.openstackRequest.mockResolvedValue(response);

      await expect(
        createServerAction(scope, {
          ...imageLaunch,
          networks: { mode: "ports", ids: [portId] },
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("does not submit launch when Neutron cannot verify the selected ports", async () => {
    mocks.openstackRequest.mockRejectedValue(
      new OpenStackRequestError(403, "Forbidden"),
    );
    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "ports", ids: [portId] },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("accepts the exact UTF-8 limit and rejects an overlong Base64 result before launch or rebuild", async () => {
    const userData = "\u20ac".repeat(MAX_NOVA_USER_DATA_BYTES / 3);
    const input = { ...imageLaunch, networks: { mode: "none" as const } };
    const accepted = await createServerAction(scope, { ...input, userData });
    expect(accepted.ok).toBe(true);
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body.server.user_data,
    ).toHaveLength(65_532);
    mocks.executeOpenStackMutation.mockClear();
    for (const result of [
      await createServerAction(scope, { ...input, userData: `${userData}a` }),
      await rebuildServerAction(scope, serverId, {
        imageRef: imageId,
        userData: `${userData}a`,
      }),
    ]) {
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "validation-failed",
          message: expect.stringContaining("49,149 UTF-8 bytes"),
        },
      });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("creates an image-backed boot volume through Nova block device mapping", async () => {
    await createServerAction(scope, {
      name: "database-1",
      networks: { mode: "none" },
      count: 2,
      flavorRef: "m1.small",
      bootSource: "image-volume",
      imageRef: imageId,
      volumeSize: 40,
      volumeType: "fast-type-id",
      deleteOnTermination: true,
    });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          server: expect.objectContaining({
            block_device_mapping_v2: [
              {
                boot_index: 0,
                uuid: imageId,
                source_type: "image",
                destination_type: "volume",
                volume_size: 40,
                volume_type: "fast-type-id",
                delete_on_termination: true,
              },
            ],
            min_count: 2,
            max_count: 2,
          }),
        },
        invalidates: ["/compute", "/compute/instances", "/compute/volumes"],
      }),
    );
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body.server,
    ).not.toHaveProperty("imageRef");
  });

  it("boots one instance from an existing volume without creating storage", async () => {
    await createServerAction(scope, volumeLaunch);

    expect(mocks.getNovaBootVolume).toHaveBeenCalledWith(scope, bootVolumeId);
    expect(mocks.getNovaBootVolume).toHaveBeenCalledBefore(
      mocks.executeOpenStackMutation,
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          server: expect.objectContaining({
            block_device_mapping_v2: [
              {
                boot_index: 0,
                uuid: bootVolumeId,
                source_type: "volume",
                destination_type: "volume",
                delete_on_termination: false,
              },
            ],
          }),
        },
        invalidates: ["/compute", "/compute/instances", "/compute/volumes"],
      }),
    );
    expect(
      mocks.executeOpenStackMutation.mock.calls[0][0].body.server,
    ).not.toHaveProperty("imageRef");
  });

  it("asks Nova for a separate boot volume per instance using the Cinder snapshot", async () => {
    await createServerAction(scope, {
      ...snapshotLaunch,
      count: 2,
      deleteOnTermination: true,
    });
    expect(mocks.getNovaBootSnapshot).toHaveBeenCalledExactlyOnceWith(
      scope,
      snapshotId,
    );
    const [{ body, invalidates }] =
      mocks.executeOpenStackMutation.mock.calls[0];
    expect(body.server.block_device_mapping_v2).toEqual([
      {
        boot_index: 0,
        uuid: snapshotId,
        source_type: "snapshot",
        destination_type: "volume",
        volume_size: 10,
        delete_on_termination: true,
      },
    ]);
    expect(body.server).not.toHaveProperty("imageRef");
    expect(body.server).toMatchObject({ min_count: 2, max_count: 2 });
    expect(invalidates).toContain("/compute/volumes");
  });

  it("rejects a boot volume smaller than the current Cinder snapshot", async () => {
    await expect(
      createServerAction(scope, { ...snapshotLaunch, volumeSize: 7 }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "Enter a boot volume size of at least 8 GiB.",
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not launch if the snapshot was deleted or the project changed before submission", async () => {
    for (const code of ["not-found", "context-changed"]) {
      const failure = { ok: false, error: { code } };
      mocks.getNovaBootSnapshot.mockResolvedValueOnce(failure);
      await expect(createServerAction(scope, snapshotLaunch)).resolves.toEqual(
        failure,
      );
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects malformed snapshot IDs before cloud reads", async () => {
    await expect(
      createServerAction(scope, { ...snapshotLaunch, snapshotRef: "invalid" }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.getNovaBootSnapshot).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects launching multiple instances from one existing volume", async () => {
    const result = await createServerAction(scope, {
      ...volumeLaunch,
      count: 2,
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "An existing boot volume can launch only one instance.",
      },
    });
    expect(mocks.getNovaBootVolume).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not submit to Nova if Cinder no longer considers the boot volume eligible", async () => {
    const failure = { ok: false, error: { code: "conflict" } };
    mocks.getNovaBootVolume.mockResolvedValueOnce(failure);
    await expect(createServerAction(scope, volumeLaunch)).resolves.toEqual(
      failure,
    );
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects a launch count below one before contacting Nova", async () => {
    const result = await createServerAction(scope, {
      networks: { mode: "none" },
      name: "web-1",
      count: 0,
      flavorRef: "m1.small",
      bootSource: "image",
      imageRef: imageId,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects invalid metadata before contacting Nova", async () => {
    const result = await replaceServerMetadataAction(scope, "server-a", {
      ["x".repeat(256)]: "value",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects metadata-only volume snapshots for both image launch paths and rebuild", async () => {
    mocks.getGlanceImageChoice.mockResolvedValue({
      id: imageId,
      source: "volume-snapshot",
    });
    const networks = { mode: "none" as const };
    const results = [
      await createServerAction(scope, { ...imageLaunch, networks }),
      await createServerAction(scope, {
        ...imageLaunch,
        networks,
        bootSource: "image-volume",
        volumeSize: 1,
      }),
      await rebuildServerAction(scope, serverId, { imageRef: imageId }),
    ];
    for (const result of results) {
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "conflict",
          message: "Restore from a Cinder volume snapshot instead.",
        },
      });
    }
    expect(mocks.getGlanceImageChoice).toHaveBeenCalledTimes(3);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("checks fresh Nova root disk capacity against the Glance image before local boot", async () => {
    mocks.getGlanceImageChoice.mockResolvedValue({
      id: imageId,
      size: 10 * 1024 ** 3,
      min_disk: 0,
    });
    const flavorRef = "1";
    mocks.openstackRequest.mockResolvedValue({
      flavor: {
        id: flavorRef,
        disk: 1,
        ram: 512,
        "OS-FLV-EXT-DATA:ephemeral": 20,
      },
    });
    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        flavorRef,
        networks: { mode: "none" },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "Image requires at least 10 GiB root disk.",
      },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        serviceType: "compute",
        path: "/flavors/1",
        regionId: scope.regionId,
      }),
    );
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("checks a new boot volume's size separately from flavor RAM and root disk", async () => {
    mocks.getGlanceImageChoice.mockResolvedValue({
      id: imageId,
      size: 1024 ** 3,
      virtual_size: 10 * 1024 ** 3,
      min_ram: 1024,
    });
    const input = {
      ...imageLaunch,
      bootSource: "image-volume" as const,
      networks: { mode: "none" as const },
      volumeSize: 10,
    };
    await expect(
      createServerAction(scope, { ...input, volumeSize: 9 }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "Enter a boot volume size of at least 10 GiB.",
      },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({
      flavor: { id: input.flavorRef, disk: 1, ram: 512 },
    });
    await expect(createServerAction(scope, input)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "validation-failed",
        message: "Image requires at least 1 GiB RAM.",
      },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({
      flavor: { id: input.flavorRef, disk: 1, ram: 1024 },
    });
    await expect(createServerAction(scope, input)).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });

  it("does not submit a launch when Nova returns a different flavor", async () => {
    mocks.getGlanceImageChoice.mockResolvedValue({ id: imageId, min_disk: 2 });
    mocks.openstackRequest.mockResolvedValue({
      flavor: { id: "another", disk: 20, ram: 2048 },
    });
    await expect(
      createServerAction(scope, {
        ...imageLaunch,
        networks: { mode: "none" },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response", retryable: true },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("uses the verified image ID for an image-backed instance snapshot", async () => {
    mocks.getGlanceImageChoice.mockResolvedValue({
      id: imageId,
      source: "disk-snapshot",
    });
    await expect(
      rebuildServerAction(scope, serverId, {
        imageRef: imageId.toUpperCase(),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.getGlanceImageChoice).toHaveBeenCalledExactlyOnceWith(
      scope,
      imageId,
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "compute 2.79",
        body: { rebuild: expect.objectContaining({ imageRef: imageId }) },
      }),
    );
  });

  it.each(["network-error", "invalid-response", "service-error"] as const)(
    "does not allow blind rebuild retry after an unconfirmed %s write",
    async (code) => {
      mocks.executeOpenStackMutation.mockResolvedValueOnce({
        ok: false,
        error: { code, message: "Synthetic response failure", retryable: true },
      });
      await expect(
        rebuildServerAction(scope, serverId, { imageRef: imageId }),
      ).resolves.toMatchObject({
        ok: false,
        error: {
          code,
          message: expect.stringContaining("Check instance Activity"),
          retryable: false,
        },
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a failed preflight retryable without submitting a rebuild", async () => {
    mocks.getGlanceImageChoice.mockRejectedValueOnce(
      new OpenStackRequestError(503, "Unavailable"),
    );
    await expect(
      rebuildServerAction(scope, serverId, { imageRef: imageId }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-error", retryable: true, requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not mistake a failed rebuild target read for an uncertain write", async () => {
    mocks.rebuildTarget.mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid-response", message: "Could not verify instance", retryable: false },
      scope,
    });
    await expect(rebuildServerAction(scope, serverId, { imageRef: imageId })).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("keeps catalog discovery retryable when it fails before the rebuild write", async () => {
    const failure = {
      ok: false,
      error: {
        code: "service-error",
        message: "Cloud service discovery is temporarily unavailable.",
        retryable: true,
        requestAttempted: false,
      },
    };
    mocks.executeOpenStackMutation.mockResolvedValueOnce(failure);
    await expect(
      rebuildServerAction(scope, serverId, { imageRef: imageId }),
    ).resolves.toEqual(failure);
    expect(mocks.rebuildTarget).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });

  it("does not submit a write for a stale selection or forbidden Glance read", async () => {
    mocks.getGlanceImageChoice
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(
      createServerAction(scope, { ...imageLaunch, networks: { mode: "none" } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    await expect(
      rebuildServerAction(scope, serverId, { imageRef: imageId }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "permission-denied" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not read Glance after the project changes", async () => {
    const failure = { ok: false, error: { code: "context-changed" } };
    mocks.guard.mockResolvedValueOnce({ ok: false, result: failure });
    await expect(
      createServerAction(scope, { ...imageLaunch, networks: { mode: "none" } }),
    ).resolves.toEqual(failure);
    expect(mocks.getGlanceImageChoice).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("reimages the verified boot volume through Nova without sending capability or confirmation fields", async () => {
    mocks.rebuildTarget.mockResolvedValue({
      ok: true,
      scope,
      data: {
        instanceName: "server-name",
        apiVersion: "compute 2.93",
        bootVolume,
      },
    });
    mocks.getGlanceImageChoice.mockResolvedValue({
      id: imageId,
      disk_format: "raw",
      size: 2 ** 28,
    });
    await expect(
      rebuildServerAction(scope, serverId, {
        imageRef: imageId,
        bootVolume: { id: bootVolumeId, confirmation: "server-name" },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        apiVersion: "compute 2.93",
        path: `/servers/${serverId}/action`,
        body: {
          rebuild: {
            imageRef: imageId,
            key_name: undefined,
            metadata: undefined,
            preserve_ephemeral: false,
            user_data: undefined,
          },
        },
        invalidates: expect.arrayContaining([
          `/compute/volumes/${bootVolumeId}`,
        ]),
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(
      transform({ server: { id: serverId, adminPass: "not needed" } }),
    ).toEqual({ id: serverId });
  });

  it.each([
    {},
    { bootVolume: { id: imageId, confirmation: "server-name" } },
    { bootVolume: { id: bootVolumeId, confirmation: "old-name" } },
    {
      bootVolume: { id: bootVolumeId, confirmation: "server-name" },
      preserveEphemeral: true,
    },
  ])(
    "rejects unconfirmed, stale, or incompatible volume rebuild input %j",
    async (input) => {
      mocks.rebuildTarget.mockResolvedValue({
        ok: true,
        scope,
        data: {
          instanceName: "server-name",
          apiVersion: "compute 2.93",
          bootVolume,
        },
      });
      mocks.getGlanceImageChoice.mockResolvedValue({
        id: imageId,
        disk_format: "raw",
        size: 2 ** 28,
      });
      await expect(
        rebuildServerAction(scope, serverId, { imageRef: imageId, ...input }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    { disk_format: "qcow2", size: 2 ** 28, virtual_size: 4 * 2 ** 30 },
    { disk_format: "qcow2", size: 2 ** 28, virtual_size: null },
    { disk_format: "raw", size: 2 ** 28, min_disk: 3 },
  ])(
    "rejects a boot volume image whose required capacity is unsafe: %j",
    async (image) => {
      mocks.rebuildTarget.mockResolvedValue({
        ok: true,
        scope,
        data: {
          instanceName: "server-name",
          apiVersion: "compute 2.93",
          bootVolume,
        },
      });
      mocks.getGlanceImageChoice.mockResolvedValue({ id: imageId, ...image });
      await expect(
        rebuildServerAction(scope, serverId, {
          imageRef: imageId,
          bootVolume: { id: bootVolumeId, confirmation: "server-name" },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["start", "SHUTOFF", { "os-start": null }],
    ["stop", "ACTIVE", { "os-stop": null }],
    ["pause", "ACTIVE", { pause: null }],
    ["unpause", "PAUSED", { unpause: null }],
    ["suspend", "ACTIVE", { suspend: null }],
    ["resume", "SUSPENDED", { resume: null }],
    ["shelve", "ACTIVE", { shelve: null }],
    ["shelve", "SHUTOFF", { shelve: null }],
    ["unshelve", "SHELVED", { unshelve: null }],
    ["unshelve", "SHELVED_OFFLOADED", { unshelve: null }],
    ["lock", "ACTIVE", { lock: null }],
    ["unlock", "ACTIVE", { unlock: null }],
    ["soft-reboot", "ACTIVE", { reboot: { type: "SOFT" } }],
    ["hard-reboot", "ACTIVE", { reboot: { type: "HARD" } }],
  ] as const)(
    "checks current state before sending %s",
    async (action, status, body) => {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...lifecycleTarget, status, locked: action === "unlock" },
      });
      await expect(
        runServerLifecycleAction(scope, serverId, action),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.openstackRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          path: `/servers/${serverId}`,
          regionId: scope.regionId,
          apiVersion: "compute 2.79",
          errorMode: "throw",
        }),
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          scope,
          apiVersion: "compute 2.79",
          path: `/servers/${serverId}/action`,
          body,
          successMessage: expect.stringMatching(/requested\.$/),
          ...(action === "shelve" || action === "unshelve"
            ? { invalidates: expect.arrayContaining(["/compute/images"]) }
            : {}),
        }),
      );
    },
  );

  it.each([
    { status: "PAUSED" },
    { status: "RESCUE" },
    { locked: true },
    { "OS-EXT-STS:task_state": "pausing" },
  ])("rejects pause when the live state has changed: %j", async (fields) => {
    mocks.openstackRequest.mockResolvedValueOnce({
      server: { ...lifecycleTarget, ...fields },
    });
    await expect(
      runServerLifecycleAction(scope, serverId, "pause"),
    ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    ["suspend", { status: "SUSPENDED" }],
    ["resume", { status: "ACTIVE" }],
    ["resume", { status: "PAUSED" }],
    ["resume", { status: "SUSPENDED", locked: true }],
    ["suspend", { "OS-EXT-STS:task_state": "suspending" }],
    ["resume", { status: "SUSPENDED", "OS-EXT-STS:task_state": "resuming" }],
    ["shelve", { status: "SHELVED" }],
    ["shelve", { locked: true }],
    ["unshelve", { status: "ACTIVE" }],
    ["unshelve", { status: "SHELVED_OFFLOADED", locked: true }],
    [
      "unshelve",
      { status: "SHELVED", "OS-EXT-STS:task_state": "shelving_offloading" },
    ],
  ] as const)(
    "rejects %s when Nova reports an ineligible target: %j",
    async (action, fields) => {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...lifecycleTarget, ...fields },
      });
      await expect(
        runServerLifecycleAction(scope, serverId, action),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("sets the optional lock reason on the scoped Nova request", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ server: lifecycleTarget });
    await expect(
      runServerLifecycleAction(scope, serverId, "lock", {
        lockReason: "  Planned maintenance  ",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { lock: { locked_reason: "Planned maintenance" } },
        apiVersion: "compute 2.79",
      }),
    );
  });

  it.each([
    ["lock", { locked: true }],
    ["unlock", { locked: false }],
    ["unlock", { locked: true, "OS-EXT-STS:task_state": "pausing" }],
  ] as const)(
    "rejects %s if the live lock or task state prevents it: %j",
    async (action, fields) => {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...lifecycleTarget, ...fields },
      });
      await expect(
        runServerLifecycleAction(scope, serverId, action),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Old reason", "New reason"],
    [null, "New reason"],
    ["Old reason", null],
  ] as const)(
    "refuses to unlock after the displayed reason changes: %j to %j",
    async (expectedLockReason, locked_reason) => {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...lifecycleTarget, locked: true, locked_reason },
      });
      await expect(
        runServerLifecycleAction(scope, serverId, "unlock", {
          expectedLockReason,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: {
          code: "conflict",
          message: expect.stringContaining("The lock reason changed"),
        },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("lets Nova decide whether the caller can remove the unchanged lock", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      server: {
        ...lifecycleTarget,
        locked: true,
        locked_reason: "Maintenance",
      },
    });
    const refusal = { ok: false, error: { code: "permission-denied" }, scope };
    mocks.executeOpenStackMutation.mockResolvedValueOnce(refusal);
    await expect(
      runServerLifecycleAction(scope, serverId, "unlock", {
        expectedLockReason: "Maintenance",
      }),
    ).resolves.toBe(refusal);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({ body: { unlock: null } }),
    );
  });

  it.each([
    ["lock", { lockReason: "x".repeat(256) }],
    ["pause", { lockReason: "Not a lock" }],
    ["lock", { expectedLockReason: "Not an unlock" }],
  ] as const)(
    "rejects invalid lock options for %s before contacting Nova",
    async (action, options) => {
      await expect(
        runServerLifecycleAction(scope, serverId, action, options),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ tenant_id: "different-project" }, "permission-denied"],
    [{ id: imageId }, "permission-denied"],
    [{ locked: undefined }, "invalid-response"],
    [{ "OS-EXT-STS:task_state": undefined }, "invalid-response"],
  ] as const)(
    "fails closed when the lifecycle target cannot be verified: %j",
    async (fields, code) => {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...lifecycleTarget, ...fields },
      });
      await expect(
        runServerLifecycleAction(scope, serverId, "pause"),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("does not write when Compute is disabled or the live target read fails", async () => {
    mocks.imageEnabled.mockReturnValueOnce(false);
    await expect(
      runServerLifecycleAction(scope, serverId, "pause"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();

    mocks.openstackRequest.mockRejectedValueOnce(
      new OpenStackRequestError(404, "Missing"),
    );
    await expect(
      runServerLifecycleAction(scope, serverId, "pause"),
    ).resolves.toMatchObject({ ok: false, error: { code: "not-found", requestAttempted: false } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("reports a rate-limited preflight read without attempting the action", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(429, "Rate limited"));
    await expect(runServerLifecycleAction(scope, serverId, "pause")).resolves.toMatchObject({
      ok: false, error: { code: "rate-limited", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects invalid IDs and unrecognized action keys before reading from Nova", async () => {
    for (const [id, action] of [
      ["invalid-id", "pause"],
      [serverId, "constructor"],
      [serverId, "__proto__"],
    ]) {
      await expect(
        runServerLifecycleAction(scope, id, action as never),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    expect(mocks.guard).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    [resizeStart, "ACTIVE", { resize: { flavorRef: "flavor-b" } }, 202],
    [{ kind: "confirm", reviewedUpdatedAt: resizeReviewedAt }, "VERIFY_RESIZE", { confirmResize: null }, 204],
    [{ kind: "revert", reviewedUpdatedAt: resizeReviewedAt }, "VERIFY_RESIZE", { revertResize: null }, 202],
  ] as const)("rechecks the reviewed resize action before submitting it", async (action, status, body, accepted) => {
    mocks.openstackRequest.mockResolvedValueOnce({
      server: { ...lifecycleTarget, status, updated: resizeReviewedAt },
    });
    await expect(runServerResizeAction(scope, serverId, action)).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: "/servers/" + serverId, regionId: scope.regionId, apiVersion: "compute 2.79", errorMode: "throw",
    }));
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiVersion: "compute 2.79",
        path: "/servers/" + serverId + "/action",
        body,
      }),
    );
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform(null, accepted)).toBeNull();
    expect(() => transform(null, 200)).toThrow("did not acknowledge");
  });

  it("rejects a stale, busy, locked, foreign or mismatched instance before writing", async () => {
    const review = { ...lifecycleTarget, status: "VERIFY_RESIZE", updated: resizeReviewedAt };
    for (const [changes, code] of [
      [{ updated: "2026-12-29T11:00:10Z" }, "conflict"],
      [{ status: "ACTIVE" }, "conflict"],
      [{ locked: true }, "conflict"],
      [{ "OS-EXT-STS:task_state": "resize_reverting" }, "conflict"],
      [{ tenant_id: "project-b" }, "permission-denied"],
      [{ id: otherPortId }, "permission-denied"],
      [{ updated: undefined }, "invalid-response"],
    ] as const) {
      mocks.openstackRequest.mockResolvedValueOnce({
        server: { ...review, ...changes },
      });
      await expect(runServerResizeAction(scope, serverId, { kind: "confirm", reviewedUpdatedAt: resizeReviewedAt }))
        .resolves.toMatchObject({ ok: false, error: { code, requestAttempted: false } });
    }
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects a resize without a target flavor", async () => {
    const result = await runServerResizeAction(scope, serverId, {
      ...resizeStart,
      flavorRef: "",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("distinguishes a failed resize preflight from an uncertain write", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(503, "Unavailable"));
    await expect(runServerResizeAction(scope, serverId, resizeStart)).resolves.toMatchObject({
      ok: false, error: { code: "service-error", requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();

    mocks.openstackRequest.mockResolvedValueOnce({
      server: { ...lifecycleTarget, updated: resizeReviewedAt },
    });
    mocks.executeOpenStackMutation.mockResolvedValueOnce({
      ok: false, error: { code: "network-error", message: "Failed", retryable: true, requestId: "req-example" },
    });
    await expect(runServerResizeAction(scope, serverId, resizeStart)).resolves.toMatchObject({
      ok: false, error: { code: "network-error", retryable: false, requestId: "req-example", message: expect.stringContaining("Check instance Activity") },
    });
  });

  it("adds and removes server-wide security groups by name", async () => {
    await addServerSecurityGroupAction(scope, "server-a", {
      groupName: "web",
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: { addSecurityGroup: { name: "web" } },
        path: "/servers/server-a/action",
      }),
    );

    await removeServerSecurityGroupAction(scope, "server-a", {
      groupName: "web",
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: { removeSecurityGroup: { name: "web" } },
        path: "/servers/server-a/action",
      }),
    );
  });

  it("removes a deleted instance from saved resources", async () => {
    await deleteServerAction(scope, "server-a");

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: "/servers/server-a",
        removedResource: { kind: "instance", id: "server-a" },
      }),
    );
  });

  it("attaches and detaches existing Neutron ports through Nova", async () => {
    await attachPortAction(scope, { portId: "port-a", serverId: "server-a" });

    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiVersion: "compute 2.79",
        method: "POST",
        path: "/servers/server-a/os-interface",
        body: { interfaceAttachment: { port_id: "port-a" } },
      }),
    );

    await detachPortAction(scope, { portId: "port-a", serverId: "server-a" });

    expect(mocks.executeOpenStackMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiVersion: "compute 2.79",
        method: "DELETE",
        path: "/servers/server-a/os-interface/port-a",
      }),
    );
  });

  it.each([undefined, " 192.0.2.31 ", "2001:db8::31"])(
    "attaches a new port by network with fixed IP %s",
    async (fixedIp) => {
      mocks.openstackRequest
        .mockResolvedValueOnce({ server: lifecycleTarget })
        .mockResolvedValueOnce({
          network: {
            id: networkId,
            project_id: "network-owner",
            shared: true,
            admin_state_up: true,
          },
        });

      await expect(
        attachNetworkInterfaceAction(scope, { serverId, networkId, fixedIp }),
      ).resolves.toMatchObject({ ok: true });

      expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          path: `/servers/${serverId}`,
          regionId: "RegionOne",
          apiVersion: "compute 2.79",
        }),
      );
      expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          path: `/v2.0/networks/${networkId}`,
          serviceType: "network",
        }),
      );
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          scope,
          path: `/servers/${serverId}/os-interface`,
          method: "POST",
          body: {
            interfaceAttachment: {
              net_id: networkId,
              ...(fixedIp
                ? { fixed_ips: [{ ip_address: fixedIp.trim() }] }
                : {}),
            },
          },
        }),
      );
    },
  );

  it.each([
    {
      server: { ...lifecycleTarget, tenant_id: "another-project" },
      code: "permission-denied",
    },
    { server: { ...lifecycleTarget, locked: true }, code: "conflict" },
    {
      server: { ...lifecycleTarget, "OS-EXT-STS:task_state": "rebooting" },
      code: "conflict",
    },
  ])(
    "rejects a stale or out-of-project instance before attaching a network",
    async ({ server, code }) => {
      mocks.openstackRequest
        .mockResolvedValueOnce({ server })
        .mockResolvedValueOnce({
          network: {
            id: networkId,
            project_id: scope.projectId,
            shared: false,
            admin_state_up: true,
          },
        });

      await expect(
        attachNetworkInterfaceAction(scope, { serverId, networkId }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      id: networkId,
      project_id: "other-project",
      shared: false,
      admin_state_up: true,
    },
    {
      id: networkId,
      project_id: scope.projectId,
      shared: true,
      admin_state_up: false,
    },
    {
      id: snapshotId,
      project_id: scope.projectId,
      shared: false,
      admin_state_up: true,
    },
  ])(
    "rejects a mismatched, private cross-project, or disabled network",
    async (network) => {
      mocks.openstackRequest
        .mockResolvedValueOnce({ server: lifecycleTarget })
        .mockResolvedValueOnce({ network });
      await expect(
        attachNetworkInterfaceAction(scope, { serverId, networkId }),
      ).resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("does not accept an invalid fixed IP or simultaneous port selection", async () => {
    const invalid = [
      { serverId, networkId, fixedIp: "192.0.2.0/24" },
      { serverId, networkId, portId: "port-a" },
      { serverId, networkId: "not-an-id" },
    ];
    for (const input of invalid) {
      await expect(
        attachNetworkInterfaceAction(scope, input),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
    }
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects an empty interface attachment before contacting Nova", async () => {
    const result = await attachPortAction(scope, {
      portId: "",
      serverId: "server-a",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("only accepts an attachment response for the existing port that was requested", async () => {
    await attachPortAction(scope, { portId: "port-a", serverId: "server-a" });
    const transform = mocks.executeOpenStackMutation.mock.lastCall?.[0].transform;
    expect(transform({ interfaceAttachment: { port_id: "port-a" } })).toMatchObject({ port_id: "port-a" });
    expect(() => transform({ interfaceAttachment: { port_id: "port-b" } })).toThrow();
    expect(() => transform({ interfaceAttachment: {} })).toThrow();
  });

  it.each(["network-error", "invalid-response", "service-error"])(
    "does not retry an uncertain interface attachment (%s)",
    async (code) => {
      mocks.openstackRequest
        .mockResolvedValueOnce({ server: lifecycleTarget })
        .mockResolvedValueOnce({
          network: {
            id: networkId,
            project_id: scope.projectId,
            admin_state_up: true,
            shared: false,
          },
        });
      mocks.executeOpenStackMutation.mockResolvedValue({
        ok: false,
        error: { code, message: "Original error", retryable: true },
        scope,
      });

      for (const result of [
        await attachNetworkInterfaceAction(scope, { serverId, networkId }),
        await attachPortAction(scope, { serverId, portId }),
      ]) {
        expect(result).toMatchObject({
          ok: false,
          error: {
            code,
            message: expect.stringContaining("Nova did not confirm the attachment request"),
            retryable: false,
          },
        });
      }
    },
  );

  it("keeps an attachment preflight read failure retryable", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(
      new OpenStackRequestError(503, "Unavailable"),
    );
    await expect(
      attachNetworkInterfaceAction(scope, { serverId, networkId }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-error", retryable: true, requestAttempted: false },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    { code: "service-error", requestAttempted: false },
    { code: "conflict", status: 409 },
  ])("preserves known attachment rejections (%s)", async (error) => {
    const failure = {
      ok: false,
      error: { ...error, message: "Try again", retryable: true },
      scope,
    };
    mocks.executeOpenStackMutation.mockResolvedValueOnce(failure);
    await expect(attachPortAction(scope, { serverId, portId })).resolves.toEqual(failure);
  });

  it("omits public key material when asking Nova to generate a key pair", async () => {
    await createKeypairAction(scope, { name: "operator-key" });

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        invalidates: expect.arrayContaining(["/compute", "/quotas"]),
        body: {
          keypair: {
            name: "operator-key",
            type: "ssh",
            public_key: undefined,
          },
        },
      }),
    );
  });

  it("URL-encodes a validated key-pair name before deletion", async () => {
    await deleteKeypairAction(scope, "operator.key");

    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        invalidates: expect.arrayContaining(["/compute", "/quotas"]),
        method: "DELETE",
        path: "/os-keypairs/operator.key",
      }),
    );
    const { transform } = mocks.executeOpenStackMutation.mock.calls[0][0];
    expect(transform(null, 204)).toBeNull();
    expect(() => transform(null, 202)).toThrow("did not confirm");
  });

  it.each([200, null])("retrieves scoped console output (length %s)", async (length) => {
    mocks.openstackRequest.mockResolvedValueOnce({ server: lifecycleTarget });
    await expect(
      getServerConsoleOutputAction(scope, serverId.toUpperCase(), length),
    ).resolves.toMatchObject({ ok: true, data: "boot complete", scope });

    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: `/servers/${serverId}`,
      regionId: scope.regionId,
    }));
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(2, {
      regionId: "RegionOne",
      serviceType: "compute",
      serviceName: "nova",
      path: `/servers/${serverId}/action`,
      method: "POST",
      apiVersion: "compute 2.79",
      maxResponseBytes: 2 * 1024 * 1024,
      errorMode: "throw",
      body: { "os-getConsoleOutput": length === null ? {} : { length } },
    });
  });

  it.each([
    ["server-a", 35],
    [serverId, -1],
    [serverId, 10_001],
    [serverId, 1.5],
  ])("rejects invalid console output requests before contacting Nova (%s, %s)", async (id, length) => {
    await expect(
      getServerConsoleOutputAction(scope, id, length),
    ).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });

    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("does not contact Nova for a stale scope or disabled region", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(getServerConsoleOutputAction(scope, serverId, 35)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mocks.imageEnabled.mockReturnValueOnce(false);
    await expect(getServerConsoleOutputAction(scope, serverId, 35)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([
    { ...lifecycleTarget, tenant_id: "another-project" },
    { ...lifecycleTarget, id: portId },
  ])("does not fetch console output for a different project or server", async (server) => {
    mocks.openstackRequest.mockResolvedValueOnce({ server });
    await expect(getServerConsoleOutputAction(scope, serverId, 35)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("offers a shorter log request without exposing an oversized or partial response", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ server: lifecycleTarget })
      .mockRejectedValueOnce(new OpenStackResponseTooLargeError());
    await expect(getServerConsoleOutputAction(scope, serverId, null)).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed", message: "The log response exceeded 2 MiB. Request fewer lines." },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it.each([
    { output: "", expected: { ok: true, data: "" } },
    { output: {}, expected: { ok: false, error: { code: "invalid-response" } } },
  ])("distinguishes empty console output from malformed output", async ({ output, expected }) => {
    mocks.openstackRequest.mockResolvedValueOnce({ server: lifecycleTarget }).mockResolvedValueOnce({ output });
    await expect(getServerConsoleOutputAction(scope, serverId, 35)).resolves.toMatchObject(expected);
  });
});
