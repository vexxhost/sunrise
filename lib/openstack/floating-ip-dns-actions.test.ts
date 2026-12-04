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
  changeFloatingIpReverseDnsAction,
  changeInstanceFloatingIpDnsRecordAction,
  createFloatingIpDnsRecordAction,
  getFloatingIpReverseDnsAction,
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
  fip: unknown = attached,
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

  describe("floating IP reverse DNS", () => {
    const reverseTarget = { floatingIpId, expectedAddress };
    const reverseId = `${scope.regionId}:${floatingIpId}`;
    const inactive = {
      id: reverseId,
      address: expectedAddress,
      ptrdname: null,
      ttl: null,
      description: null,
      status: "INACTIVE",
      action: "NONE",
    };
    const configured = {
      ...inactive,
      ptrdname: "mail.example.test.",
      ttl: 0,
      description: "Mail server",
      status: "ACTIVE",
    };
    const initial = { name: null, ttl: null, description: null };
    const previous = {
      name: configured.ptrdname,
      ttl: configured.ttl,
      description: configured.description,
    };
    const set = {
      operation: "set",
      name: "new.example.test",
      ttl: null,
    } as const;
    const clear = { operation: "clear" } as const;

    function setRole(role = "member") {
      mocks.getSession.mockResolvedValue({
        ...scope,
        keystoneProjectToken: "scoped-token",
        keystoneProjectRoles: [{ id: `${role}-role`, name: role }],
      });
    }

    function mockReverseDns(record: unknown, fip: unknown = floatingip) {
      mocks.openstackRequest.mockReset();
      mocks.openstackRequest
        .mockResolvedValueOnce({ floatingip: fip })
        .mockResolvedValueOnce(record);
    }

    it("reads the region-qualified PTR only after verifying the owned Neutron address", async () => {
      setRole();
      mockReverseDns(inactive);
      await expect(
        getFloatingIpReverseDnsAction(scope, reverseTarget),
      ).resolves.toEqual({
        name: null,
        ttl: null,
        description: null,
        status: "INACTIVE",
        action: "NONE",
        writeAccess: "allowed",
      });
      expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          serviceType: "network",
          regionId: scope.regionId,
          path: `/v2.0/floatingips/${floatingIpId}`,
        }),
      );
      expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          serviceType: "dns",
          regionId: scope.regionId,
          path: `/v2/reverse/floatingips/${reverseId}`,
        }),
      );
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it("keeps configured targets, zero TTL, and provisioning state separate from forward DNS", async () => {
      mockReverseDns({
        ...inactive,
        ptrdname: "mail.example.test.",
        ttl: 0,
        status: "PENDING",
        action: "UPDATE",
      });
      await expect(
        getFloatingIpReverseDnsAction(scope, reverseTarget),
      ).resolves.toEqual({
        name: "mail.example.test.",
        ttl: 0,
        description: null,
        status: "PENDING",
        action: "UPDATE",
        writeAccess: "read-only-role",
      });
    });

    it("reports Neutron allocation DNS as read-only even for an admin", async () => {
      setRole("admin");
      mockReverseDns(configured, { ...floatingip, dns_name: "allocated" });
      await expect(
        getFloatingIpReverseDnsAction(scope, reverseTarget),
      ).resolves.toMatchObject({
        name: configured.ptrdname,
        writeAccess: "allocation-dns",
      });
    });

    it("verifies the Nova interface and Neutron binding before reading its PTR", async () => {
      setRole();
      mocks.openstackRequest.mockReset();
      mockBindingReads();
      mocks.openstackRequest.mockResolvedValueOnce(configured);
      await expect(
        getFloatingIpReverseDnsAction(scope, target),
      ).resolves.toMatchObject({
        name: configured.ptrdname,
        writeAccess: "allowed",
      });
      expect(
        mocks.openstackRequest.mock.calls.map(([{ path }]) => path),
      ).toEqual([
        `/servers/${instance.serverId}`,
        `/servers/${instance.serverId}/os-interface/${instance.portId}`,
        `/v2.0/ports/${instance.portId}`,
        `/v2.0/floatingips/${floatingIpId}`,
        `/v2/reverse/floatingips/${reverseId}`,
      ]);
    });

    it.each([
      ["detached floating IP", floatingip, {}, 409],
      ["moved floating IP", { ...attached, port_id: zone.id }, {}, 409],
      [
        "changed fixed IP",
        { ...attached, fixed_ip_address: "10.0.0.6" },
        {},
        409,
      ],
      ["reassigned port", attached, { deviceId: zone.id }, 409],
      ["foreign instance", attached, { instanceProject: "other-project" }, 404],
    ] as const)(
      "refuses PTR reads and writes for a %s",
      async (_label, binding, options, status) => {
        setRole();
        function mockAttachment() {
          mocks.openstackRequest.mockReset();
          mockBindingReads(binding, options);
        }
        mockAttachment();
        await expect(
          getFloatingIpReverseDnsAction(scope, target),
        ).rejects.toMatchObject({ status });
        expect(mocks.openstackRequest).not.toHaveBeenCalledWith(
          expect.objectContaining({ serviceType: "dns" }),
        );

        mockAttachment();
        await expect(
          changeFloatingIpReverseDnsAction(scope, {
            ...target,
            previous,
            change: clear,
          }),
        ).resolves.toMatchObject({
          ok: false,
          error: { code: status === 409 ? "conflict" : "not-found" },
        });
        expect(mocks.openstackRequest).not.toHaveBeenCalledWith(
          expect.objectContaining({ serviceType: "dns" }),
        );
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        initial,
        inactive,
        set,
        { ptrdname: "new.example.test.", ttl: null, description: null },
      ],
      [
        previous,
        configured,
        { ...set, ttl: 600 },
        {
          ptrdname: "new.example.test.",
          ttl: 600,
          description: configured.description,
        },
      ],
      [previous, configured, clear, { ptrdname: null }],
    ] as const)(
      "writes the verified instance Floating IP PTR",
      async (previous, ptr, change, body) => {
        setRole();
        mocks.openstackRequest.mockReset();
        mockBindingReads();
        mocks.openstackRequest.mockResolvedValueOnce(ptr);
        await expect(
          changeFloatingIpReverseDnsAction(scope, {
            ...target,
            previous,
            change,
          }),
        ).resolves.toMatchObject({ ok: true });
        expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            path: `/v2/reverse/floatingips/${reverseId}`,
            method: "PATCH",
            body,
          }),
        );
      },
    );

    it.each([
      { ...scope, projectId: "another-project" },
      { ...scope, regionId: "RegionTwo" },
    ])(
      "rejects a project or region switch before reading any floating IP",
      async (stale) => {
        await expect(
          getFloatingIpReverseDnsAction(stale, reverseTarget),
        ).rejects.toMatchObject({ status: 403 });
        expect(mocks.openstackRequest).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        {
          ...floatingip,
          project_id: "another-project",
          tenant_id: scope.projectId,
        },
        404,
      ],
      [{ ...floatingip, id: zone.id }, 404],
      [{ ...floatingip, floating_ip_address: "192.0.2.16" }, 409],
    ] as const)(
      "does not query Designate for an unowned or changed address",
      async (fip, status) => {
        mockReverseDns(inactive, fip);
        await expect(
          getFloatingIpReverseDnsAction(scope, reverseTarget),
        ).rejects.toMatchObject({ status });
        expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      { ...inactive, id: `RegionTwo:${floatingIpId}` },
      { ...inactive, id: `${scope.regionId}:${zone.id}` },
      { ...inactive, address: "192.0.2.16" },
    ])(
      "rejects a mismatched PTR response rather than displaying another address",
      async (record) => {
        mockReverseDns(record);
        await expect(
          getFloatingIpReverseDnsAction(scope, reverseTarget),
        ).rejects.toThrow("Designate returned a different floating IP");
      },
    );

    it.each([403, 404, 503])(
      "does not report an unconfigured PTR when Designate returns %i",
      async (status) => {
        mocks.openstackRequest.mockReset();
        mocks.openstackRequest
          .mockResolvedValueOnce({ floatingip })
          .mockRejectedValueOnce(
            new OpenStackRequestError(status, "Could not read reverse DNS"),
          );
        await expect(
          getFloatingIpReverseDnsAction(scope, reverseTarget),
        ).rejects.toMatchObject({ status });
      },
    );

    it("does not read or write a PTR when the region has no Designate endpoint", async () => {
      setRole();
      mocks.getServiceEndpoint.mockResolvedValue(undefined);
      await expect(
        changeFloatingIpReverseDnsAction(scope, {
          ...reverseTarget,
          previous: initial,
          change: set,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { status: 503 },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it.each(["reader", "custom"])(
      "does not offer writes to the %s role",
      async (role) => {
        setRole(role);
        await expect(
          changeFloatingIpReverseDnsAction(scope, {
            ...reverseTarget,
            previous: initial,
            change: set,
          }),
        ).resolves.toMatchObject({ ok: false, error: { status: 403 } });
        expect(mocks.openstackRequest).not.toHaveBeenCalled();
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it.each([
      { ...scope, regionId: "RegionTwo" },
      { ...scope, projectId: "another-project" },
    ])("rejects writes from a stale project or region", async (stale) => {
      setRole();
      await expect(
        changeFloatingIpReverseDnsAction(stale, {
          ...reverseTarget,
          previous: initial,
          change: set,
        }),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    });

    it.each([
      "192.0.2.15",
      "2001:db8::1",
      "www",
      "https://example.test/",
      "example.test\nother.test",
    ])("rejects invalid PTR target %s", async (name) => {
      setRole();
      await expect(
        changeFloatingIpReverseDnsAction(scope, {
          ...reverseTarget,
          previous: initial,
          change: { ...set, name },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.openstackRequest).not.toHaveBeenCalled();
    });

    it.each([
      { ...floatingip, project_id: "another-project" },
      { ...floatingip, floating_ip_address: "192.0.2.16" },
      { ...floatingip, dns_name: "allocated", dns_domain: "example.test." },
      { ...floatingip, dns_domain: "example.test." },
    ])(
      "does not edit a foreign, changed, or Neutron-named address",
      async (fip) => {
        setRole();
        mockReverseDns(inactive, fip);
        await expect(
          changeFloatingIpReverseDnsAction(scope, {
            ...reverseTarget,
            previous: initial,
            change: set,
          }),
        ).resolves.toMatchObject({ ok: false });
        expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it.each([
      { ...configured, address: "192.0.2.16" },
      { ...configured, id: `RegionTwo:${floatingIpId}` },
      { ...configured, ttl: 60 },
      { ...configured, ptrdname: "different.example.test." },
      { ...configured, description: "Changed externally" },
      { ...configured, status: "ERROR" },
      { ...configured, action: "DELETE" },
      { ...configured, status: "PENDING" },
      inactive,
    ])(
      "does not clear a stale, pending, missing, or mismatched PTR",
      async (record) => {
        setRole();
        mockReverseDns(record);
        await expect(
          changeFloatingIpReverseDnsAction(scope, {
            ...reverseTarget,
            previous,
            change: clear,
          }),
        ).resolves.toMatchObject({ ok: false });
        expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      },
    );

    it("sets a new PTR using a fully qualified name and the reverse zone default TTL", async () => {
      setRole();
      mockReverseDns(inactive);
      await expect(
        changeFloatingIpReverseDnsAction(scope, {
          ...reverseTarget,
          previous: initial,
          change: set,
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          scope,
          method: "PATCH",
          serviceType: "dns",
          serviceName: "designate",
          path: `/v2/reverse/floatingips/${reverseId}`,
          endpointOverride: "https://dns.example.test/",
          body: { ptrdname: "new.example.test.", ttl: null, description: null },
        }),
      );
    });

    it("replaces a configured PTR, preserving its description and allowing a zero TTL", async () => {
      setRole("admin");
      mockReverseDns(configured);
      await expect(
        changeFloatingIpReverseDnsAction(scope, {
          ...reverseTarget,
          previous,
          change: { ...set, ttl: 0 },
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "PATCH",
          body: {
            ptrdname: "new.example.test.",
            ttl: 0,
            description: "Mail server",
          },
        }),
      );
    });

    it("clears only the PTR, using a version-relative PATCH and no response body", async () => {
      setRole();
      mocks.getServiceEndpoint.mockResolvedValue("https://dns.example.test/v2");
      mockReverseDns(configured);
      await expect(
        changeFloatingIpReverseDnsAction(scope, {
          ...reverseTarget,
          previous,
          change: clear,
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "PATCH",
          path: `/reverse/floatingips/${reverseId}`,
          body: { ptrdname: null },
        }),
      );
      expect(
        mocks.executeOpenStackMutation.mock.calls[0][0].transform(null),
      ).toBeNull();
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
