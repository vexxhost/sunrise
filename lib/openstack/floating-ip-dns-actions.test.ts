import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_TABLE_PAGE_SIZES,
  MAX_DATA_TABLE_PAGE_SIZE,
} from "@/lib/data-table-pagination";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServiceEndpoint: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
  executeOpenStackMutation: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.getSession,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.getServiceEndpoint,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));

import {
  changeInstanceFloatingIpDnsRecordAction,
  createFloatingIpDnsRecordAction,
  listFloatingIpDnsRecordsAction,
  listFloatingIpDnsSummariesAction,
} from "./floating-ip-dns-actions";
import { OpenStackRequestError } from "./request";

const scope = {
  regionId: "RegionOne",
  projectId: "11111111222243338444555555555555",
};
const zone = {
  id: "048b86e1-23c1-4059-8622-9634d9d7dd34",
  project_id: scope.projectId,
  name: "example.test.",
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
};
const floatingip = {
  id: "b4521c39-85aa-4ca7-9eaf-dff231b831a8",
  project_id: scope.projectId,
  floating_ip_address: "192.0.2.15",
};
const input = {
  floatingIpId: floatingip.id,
  expectedAddress: floatingip.floating_ip_address,
  zoneId: zone.id,
  name: "api",
  ttl: 300,
};
const instance = {
  serverId: "85a43715-4802-436b-8fa9-e92001514383",
  portId: "2e14d262-af43-4c7e-9346-2bf89f540c4f",
  fixedIpAddress: "10.0.0.5",
};
const attached = {
  ...floatingip,
  port_id: instance.portId,
  fixed_ip_address: instance.fixedIpAddress,
};
const manualRecord = {
  id: "b8521c39-85aa-4ca7-9eaf-dff231b831a8",
  zone_id: zone.id,
  project_id: scope.projectId,
  name: "api.example.test.",
  type: "A",
  status: "ACTIVE",
  action: "NONE",
  records: [attached.floating_ip_address],
  version: 3,
};
const { floatingIpId, expectedAddress } = input;
const target = { floatingIpId, expectedAddress, instance };
const deleteRecord = {
  operation: "delete",
  recordsetId: manualRecord.id,
  version: manualRecord.version,
} as const;

function mockBindingReads(
  fip = attached,
  { instanceProject = scope.projectId, deviceId = instance.serverId } = {},
) {
  const fixed_ips = [{ ip_address: instance.fixedIpAddress }];
  mocks.openstackRequest
    .mockResolvedValueOnce({
      server: {
        id: instance.serverId,
        tenant_id: instanceProject,
        status: "SHUTOFF",
        locked: true,
      },
    })
    .mockResolvedValueOnce({
      interfaceAttachment: { port_id: instance.portId, fixed_ips },
    })
    .mockResolvedValueOnce({
      port: {
        id: instance.portId,
        project_id: scope.projectId,
        device_id: deviceId,
        device_owner: "compute:nova",
        fixed_ips,
      },
    })
    .mockResolvedValueOnce({ floatingip: fip });
}

describe("floating IP DNS actions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "scoped-token",
    });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.getServiceEndpoint.mockResolvedValue("https://dns.example.test/");
    mocks.openstackRequest
      .mockResolvedValueOnce({ floatingip })
      .mockResolvedValueOnce(zone);
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      data: null,
      scope,
    });
  });

  it("creates only an A record with the address re-read from Neutron", async () => {
    await expect(
      createFloatingIpDnsRecordAction(scope, input),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        serviceType: "network",
        regionId: scope.regionId,
        path: `/v2.0/floatingips/${floatingip.id}`,
      }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope,
        serviceType: "dns",
        method: "POST",
        path: `/v2/zones/${zone.id}/recordsets`,
        body: {
          name: "api.example.test.",
          type: "A",
          ttl: 300,
          records: ["192.0.2.15"],
        },
      }),
    );
  });

  it("rejects a stale region before reading Neutron", async () => {
    await expect(
      createFloatingIpDnsRecordAction(
        { ...scope, regionId: "RegionTwo" },
        input,
      ),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["foreign allocation", { project_id: "different-project" }, "not-found"],
    ["different allocation ID", { id: zone.id }, "not-found"],
    ["changed address", { floating_ip_address: "192.0.2.16" }, "conflict"],
  ])("rejects a %s without writing DNS", async (_label, fields, code) => {
    mocks.openstackRequest.mockReset();
    mocks.openstackRequest.mockResolvedValueOnce({
      floatingip: { ...floatingip, ...fields },
    });
    await expect(
      createFloatingIpDnsRecordAction(scope, input),
    ).resolves.toMatchObject({ ok: false, error: { code } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not write DNS if the floating IP was released", async () => {
    mocks.openstackRequest.mockReset();
    mocks.openstackRequest.mockRejectedValueOnce(
      new OpenStackRequestError(404, "Missing"),
    );
    await expect(
      createFloatingIpDnsRecordAction(scope, input),
    ).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not write outside an owned, active primary zone", async () => {
    mocks.openstackRequest.mockReset();
    mocks.openstackRequest
      .mockResolvedValueOnce({ floatingip })
      .mockResolvedValueOnce({ ...zone, type: "SECONDARY" });
    await expect(
      createFloatingIpDnsRecordAction(scope, input),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("surfaces an upstream conflict without a follow-up write", async () => {
    mocks.executeOpenStackMutation.mockResolvedValueOnce({
      ok: false,
      scope,
      error: { code: "conflict", status: 409 },
    });
    await expect(
      createFloatingIpDnsRecordAction(scope, input),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "conflict",
        message: expect.stringContaining("conflicts"),
      },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledTimes(1);
  });

  it("verifies the Nova interface and Neutron binding even on a locked instance", async () => {
    mocks.openstackRequest.mockReset();
    mockBindingReads();
    mocks.openstackRequest.mockResolvedValueOnce(zone);
    await expect(
      createFloatingIpDnsRecordAction(scope, { ...input, instance }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.openstackRequest.mock.calls.map(([{ path }]) => path)).toEqual(
      [
        `/servers/${instance.serverId}`,
        `/servers/${instance.serverId}/os-interface/${instance.portId}`,
        `/v2.0/ports/${instance.portId}`,
        `/v2.0/floatingips/${floatingip.id}`,
        `/v2/zones/${zone.id}`,
      ],
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ serviceType: "dns", method: "POST" }),
    );
  });

  it.each([
    ["floating IP moved", { ...attached, port_id: zone.id }, {}, "conflict"],
    [
      "fixed address changed",
      { ...attached, fixed_ip_address: "10.0.0.6" },
      {},
      "conflict",
    ],
    ["port moved", attached, { deviceId: zone.id }, "conflict"],
    [
      "foreign instance",
      attached,
      { instanceProject: "other-project" },
      "not-found",
    ],
  ] as const)(
    "does not create DNS when the %s",
    async (_label, binding, options, code) => {
      mocks.openstackRequest.mockReset();
      mockBindingReads(binding, options);
      await expect(
        createFloatingIpDnsRecordAction(scope, { ...input, instance }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each(["update", "delete"] as const)(
    "allows %s of a matching owned record",
    async (operation) => {
      mocks.openstackRequest.mockReset();
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(manualRecord);
      mockBindingReads();
      const change =
        operation === "delete"
          ? deleteRecord
          : { ...deleteRecord, operation, fields: { ttl: 600 } };
      await expect(
        changeInstanceFloatingIpDnsRecordAction(scope, target, zone.id, change),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: operation === "update" ? "PUT" : "DELETE",
          path: `/v2/zones/${zone.id}/recordsets/${manualRecord.id}`,
        }),
      );
    },
  );

  it.each([
    [
      { ...manualRecord, records: ["192.0.2.19"] },
      attached,
      "no longer references",
    ],
    [
      manualRecord,
      { ...attached, dns_name: "aPi", dns_domain: "EXAMPLE.test." },
      "read-only",
    ],
    [manualRecord, { ...attached, port_id: zone.id }, "no longer associated"],
  ] as const)(
    "rejects a stale or allocation-owned target before deleting DNS (%s)",
    async (record, binding, message) => {
      mocks.openstackRequest.mockReset();
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(record);
      mockBindingReads(binding);
      await expect(
        changeInstanceFloatingIpDnsRecordAction(
          scope,
          target,
          zone.id,
          deleteRecord,
        ),
      ).resolves.toMatchObject({
        ok: false,
        error: { message: expect.stringContaining(message) },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("scopes the lookup to the IPv4 value and owned recordsets", async () => {
    const record = {
      id: "b8521c39-85aa-4ca7-9eaf-dff231b831a8",
      zone_id: zone.id,
      project_id: scope.projectId,
      name: "api.example.test.",
      type: "A",
      status: "ACTIVE",
      action: "NONE",
      records: ["192.0.2.15", "192.0.2.16"],
    };
    mocks.openstackRequest.mockReset();
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [
          record,
          { ...record, project_id: "another-project" },
          { ...record, records: ["192.0.2.16"] },
        ],
      })
      .mockResolvedValueOnce({ zones: [zone] });
    await expect(
      listFloatingIpDnsRecordsAction(scope, "192.0.2.15"),
    ).resolves.toMatchObject({
      recordsets: [{ ...record, zoneName: zone.name, zoneReady: true }],
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: "/v2/recordsets?limit=11&sort_key=name&sort_dir=asc&type=A&data=192.0.2.15",
      }),
    );
    await expect(listFloatingIpDnsRecordsAction(scope, "")).rejects.toThrow();
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("looks up visible addresses in one scope and reuses the owned zone read", async () => {
    const record = {
      id: "b8521c39-85aa-4ca7-9eaf-dff231b831a8",
      zone_id: zone.id,
      project_id: scope.projectId,
      name: "api.example.test.",
      type: "A",
      status: "ACTIVE",
      action: "NONE",
      records: ["192.0.2.15", "192.0.2.16"],
    };
    mocks.openstackRequest.mockReset();
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      if (path.startsWith("/v2/zones?")) return { zones: [zone] };
      if (path.includes("data=192.0.2.17")) throw new Error("Unavailable");
      if (path.includes("data=192.0.2.18")) return { recordsets: [] };
      return { recordsets: [record] };
    });
    const match = { id: record.id, name: record.name, zoneId: zone.id };
    await expect(
      listFloatingIpDnsSummariesAction(scope, [
        "192.0.2.15",
        "192.0.2.16",
        "192.0.2.16",
        "192.0.2.17",
        "192.0.2.18",
      ]),
    ).resolves.toEqual([
      { address: "192.0.2.15", match, more: false, unavailable: false },
      { address: "192.0.2.16", match, more: false, unavailable: false },
      { address: "192.0.2.17", match: null, more: false, unavailable: true },
      { address: "192.0.2.18", match: null, more: false, unavailable: false },
    ]);
    expect(mocks.getServiceEndpoint).toHaveBeenCalledTimes(1);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(5);
  });

  it.each(DATA_TABLE_PAGE_SIZES)(
    "handles all %i visible addresses with bounded concurrency",
    async (size) => {
      const addresses = Array.from(
        { length: size },
        (_, index) => `192.0.2.${index + 1}`,
      );
      let active = 0;
      let peak = 0;
      mocks.openstackRequest.mockReset();
      mocks.openstackRequest.mockImplementation(async () => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return { recordsets: [] };
      });
      const summaries = await listFloatingIpDnsSummariesAction(
        scope,
        addresses,
      );
      expect(summaries.map(({ address }) => address)).toEqual(addresses);
      expect(summaries.every(({ unavailable }) => !unavailable)).toBe(true);
      expect(mocks.openstackRequest).toHaveBeenCalledTimes(size);
      expect(peak).toBe(10);
    },
  );

  it("rejects more addresses than fit on a page before calling Designate", async () => {
    await expect(
      listFloatingIpDnsSummariesAction(
        scope,
        Array(MAX_DATA_TABLE_PAGE_SIZE + 1).fill("192.0.2.15"),
      ),
    ).rejects.toThrow();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });
});
