import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  endpoint: vi.fn(),
  policy: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.session,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.policy }));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.endpoint,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.read,
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.write,
}));

import {
  listDesignateZoneShares,
  mutateDesignateZoneShare,
} from "./designate-share-server";
import {
  DesignateRecordsetCursorError,
  getDesignateRecordsetStatus,
  getIncomingDesignateZone,
  listDesignateRecordsets,
  listIncomingDesignateZoneRecordsets,
  listIncomingDesignateZones,
  lookupSharedDesignateRecordsets,
  mutateDesignateRecordset,
} from "./designate-server";
import { recordsetLookupSchema } from "./designate-recordset-input";
import { OpenStackRequestError } from "./request";

const scope = {
  projectId: "16ade46c85a1435bb86d9138d37da57e",
  regionId: "RegionOne",
};
const zoneId = "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
const otherZoneId = "b86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
const shareId = "8ec17fe1-d1f9-41b4-aa98-4eeb4c27b720";
const target = "232e37df46af42089710e2ae39111c2f";
const path = `/zones/${zoneId}/shares`;
const endpoint = "https://designate.example.test/prefix/v2/";
const zone = {
  id: zoneId,
  name: "example.test.",
  project_id: scope.projectId,
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
};
const share = {
  id: shareId,
  zone_id: zoneId,
  project_id: scope.projectId,
  target_project_id: target,
  created_at: "2026-12-02T10:00:00",
};
const grant = { operation: "share", targetProjectId: target };
const revoke = { operation: "revoke", shareId };

describe("Designate zone shares", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "project-token",
    });
    mocks.policy.mockReturnValue(defaultServicePolicy);
    mocks.endpoint.mockResolvedValue(endpoint);
    mocks.write.mockResolvedValue({ ok: true, data: null });
  });

  it("lists only shares for the verified owner and zone, including later pages", async () => {
    const laterShare = {
      ...share,
      id: otherZoneId,
      target_project_id: "86d78e93698e4b06aad4f62e04afb4c1",
    };
    mocks.read
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({
        shared_zones: [
          share,
          { ...share, target_project_id: "foreign-target", project_id: target },
          {
            ...share,
            target_project_id: "other-zone-target",
            zone_id: otherZoneId,
          },
        ],
        links: {
          next: `https://outside.example/v2${path}?marker=${shareId}&limit=1`,
        },
      })
      .mockResolvedValueOnce({ shared_zones: [laterShare] });
    await expect(listDesignateZoneShares(scope, zoneId)).resolves.toEqual(
      [share, laterShare].map(({ id, target_project_id, created_at }) => ({
        id,
        target_project_id,
        created_at,
      })),
    );
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `${path}?limit=100&marker=${shareId}`,
        endpointOverride: endpoint,
      }),
    );
  });

  it("does not fetch shares for a foreign zone even if Designate returns it", async () => {
    mocks.read.mockResolvedValueOnce({ ...zone, project_id: target });
    await expect(listDesignateZoneShares(scope, zoneId)).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("lists no shares for an owned zone that is not shared", async () => {
    mocks.read
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ shared_zones: [] });
    await expect(listDesignateZoneShares(scope, zoneId)).resolves.toEqual([]);
  });

  it("shares only with the explicit normalized project ID", async () => {
    mocks.read.mockResolvedValueOnce(zone);
    await expect(
      mutateDesignateZoneShare(scope, zoneId, {
        ...grant,
        targetProjectId: " 232E37DF-46AF-4208-9710-E2AE39111C2F ",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path,
        method: "POST",
        endpointOverride: endpoint,
        scope,
        body: { target_project_id: target },
      }),
    );
    const write = mocks.write.mock.lastCall?.[0];
    expect(write.transform(share)).toBeNull();
    expect(() =>
      write.transform({ ...share, target_project_id: scope.projectId }),
    ).toThrow();
  });

  it.each(["*", "all", scope.projectId])(
    "rejects a wildcard, non-ID or self target (%s)",
    async (targetProjectId) => {
      await expect(
        mutateDesignateZoneShare(scope, zoneId, { ...grant, targetProjectId }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["stale region", { ...scope, regionId: "RegionTwo" }, zone],
    ["a foreign zone", scope, { ...zone, project_id: target }],
    ["a pending zone", scope, { ...zone, status: "PENDING" }],
    ["a secondary zone", scope, { ...zone, type: "SECONDARY" }],
  ] as const)(
    "does not grant access from %s",
    async (_label, active, response) => {
      mocks.read.mockResolvedValueOnce(response);
      await expect(
        mutateDesignateZoneShare(active, zoneId, grant),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it("deletes only the targeted share without deleting records or forcing revoke", async () => {
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce(share);
    await expect(
      mutateDesignateZoneShare(scope, zoneId, revoke),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${path}/${shareId}` }),
    );
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `${path}/${shareId}`,
        method: "DELETE",
        body: undefined,
      }),
    );
  });

  it.each([
    { ...share, id: otherZoneId },
    { ...share, zone_id: otherZoneId },
    { ...share, project_id: target },
  ])(
    "rejects a stale, unrelated or foreign share before writing",
    async (response) => {
      mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce(response);
      await expect(
        mutateDesignateZoneShare(scope, zoneId, revoke),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found" },
      });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it("keeps the service refusal for recipient records and does not retry or remove them", async () => {
    const failure = {
      ok: false,
      error: {
        code: "validation-failed",
        status: 400,
        message: "Remove recipient recordsets before unsharing.",
      },
    };
    mocks.read.mockResolvedValueOnce(zone).mockResolvedValueOnce(share);
    mocks.write.mockResolvedValueOnce(failure);
    await expect(
      mutateDesignateZoneShare(scope, zoneId, revoke),
    ).resolves.toEqual(failure);
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });
});

describe("incoming Designate zone shares", () => {
  const recipient = { ...scope, projectId: target };
  const sharedZone = { ...zone, shared: true, email: "private@example.test" };
  const verifyPath = `${path}?target_project_id=${target}`;
  const recordsetId = "c86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
  const recordset = {
    id: recordsetId,
    zone_id: zoneId,
    project_id: target,
    name: "test.example.test.",
    type: "A",
    status: "ACTIVE",
    action: "NONE",
    records: ["192.0.2.10"],
    version: 1,
  };
  const create = {
    operation: "create",
    fields: { name: "test", type: "A", records: ["192.0.2.10"] },
  };
  const update = {
    operation: "update",
    recordsetId,
    version: 1,
    fields: { ttl: 300 },
  };
  const remove = { operation: "delete", recordsetId, version: 1 };
  const shared = { zoneAccess: "shared" } as const;

  function mockVerifiedZone() {
    mocks.read
      .mockResolvedValueOnce(sharedZone)
      .mockResolvedValueOnce({ shared_zones: [share] });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({
      ...recipient,
      keystoneProjectToken: "recipient-token",
    });
    mocks.policy.mockReturnValue(defaultServicePolicy);
    mocks.endpoint.mockResolvedValue(endpoint);
    mocks.write.mockResolvedValue({ ok: true, data: null });
  });

  it("returns only verified incoming zones and strips owner-only properties", async () => {
    mocks.read.mockImplementation(async ({ path: requestPath }) => {
      if (requestPath === "/zones?limit=100") {
        return {
          zones: [
            sharedZone,
            { ...sharedZone, id: otherZoneId },
            { ...sharedZone, id: recordsetId, project_id: target },
          ],
        };
      }
      if (requestPath === verifyPath) return { shared_zones: [share] };
      return {
        shared_zones: [
          {
            ...share,
            zone_id: otherZoneId,
            target_project_id: "another-project",
          },
        ],
      };
    });
    await expect(listIncomingDesignateZones(recipient)).resolves.toEqual([
      zone,
    ]);
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(mocks.read).toHaveBeenCalledWith(
      expect.objectContaining({ path: verifyPath }),
    );
  });

  it("tracks the recipient's recordset only while the zone is shared to that recipient", async () => {
    const receipt = { zoneId, zoneAccess: "shared", recordsetId, version: 1, operation: "create" };
    mockVerifiedZone();
    mocks.read.mockResolvedValueOnce(recordset);
    await expect(getDesignateRecordsetStatus(recipient, receipt)).resolves.toMatchObject({
      ok: true, data: "succeeded",
    });
    expect(mocks.read).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: verifyPath }));
    expect(mocks.read).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: `/zones/${zoneId}/recordsets/${recordsetId}`,
    }));

    mocks.read.mockClear().mockResolvedValueOnce(sharedZone).mockResolvedValueOnce({ shared_zones: [] });
    await expect(getDesignateRecordsetStatus(recipient, receipt)).resolves.toMatchObject({ ok: false });
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("returns the summary without private attributes on the recipient route", async () => {
    mockVerifiedZone();
    await expect(getIncomingDesignateZone(recipient, zoneId)).resolves.toEqual(
      zone,
    );
  });

  it("searches visible owner and recipient records only in zones shared with this project", async () => {
    const ownerRecord = {
      ...recordset,
      id: shareId,
      project_id: zone.project_id,
      name: "owner.example.test.",
    };
    const ungrantedZone = {
      ...sharedZone,
      id: otherZoneId,
      name: "other.test.",
    };
    mocks.read.mockImplementation(async ({ path: requestPath }) => {
      if (requestPath === "/zones?limit=100")
        return {
          zones: [
            sharedZone,
            ungrantedZone,
            { ...sharedZone, id: recordsetId, project_id: target },
          ],
        };
      if (requestPath === verifyPath) return { shared_zones: [share] };
      if (requestPath.startsWith(`/zones/${otherZoneId}/shares?`))
        return {
          shared_zones: [
            {
              ...share,
              zone_id: otherZoneId,
              target_project_id: "another-project",
            },
          ],
        };
      if (
        requestPath ===
        `/zones/${zoneId}/recordsets?limit=11&sort_key=name&sort_dir=asc&type=A&data=192.0.2.10`
      )
        return { recordsets: [ownerRecord, recordset] };
      throw new Error(`Unexpected request: ${requestPath}`);
    });
    const filters = recordsetLookupSchema.parse({ address: "192.0.2.10" });
    const result = await lookupSharedDesignateRecordsets(recipient, filters);
    expect(result.recordsets).toEqual([
      { ...ownerRecord, zoneName: zone.name },
      { ...recordset, zoneName: zone.name },
    ]);
    expect(mocks.read).toHaveBeenCalledTimes(4);
    expect(result.next).toBeUndefined();
  });

  it("combines name, address, type and status filters for incoming zones", async () => {
    const record = {
      ...recordset,
      name: "api.example.test.",
      type: "AAAA",
      status: "PENDING",
      records: ["2001:0db8:0:0:0:0:0:42"],
    };
    mocks.read
      .mockResolvedValueOnce({
        zones: [
          sharedZone,
          { ...sharedZone, id: otherZoneId, name: "other.test." },
        ],
      })
      .mockResolvedValueOnce({ shared_zones: [share] })
      .mockResolvedValueOnce({
        recordsets: [record, { ...record, id: shareId, status: "ACTIVE" }],
      })
      .mockResolvedValueOnce({ recordsets: [] });
    const result = await lookupSharedDesignateRecordsets(
      recipient,
      recordsetLookupSchema.parse({
        name: "API.example.test",
        address: "2001:db8::42",
        type: "AAAA",
        status: "PENDING",
      }),
    );
    expect(result.recordsets).toEqual([{ ...record, zoneName: zone.name }]);
    expect(mocks.read).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        path: `/zones/${zoneId}/recordsets?limit=100&sort_key=name&sort_dir=asc&name=api.example.test.&type=AAAA&status=PENDING`,
      }),
    );
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: expect.stringContaining(`marker=${shareId}`),
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(4);
  });

  it("searches a fragment in the record label without querying ungranted zones", async () => {
    const record = { ...recordset, name: "uat-metrics.example.test." };
    const ungranted = { ...sharedZone, id: otherZoneId, name: "other.test." };
    mocks.read.mockImplementation(async ({ path: requestPath }) => {
      if (requestPath === "/zones?limit=100")
        return { zones: [sharedZone, ungranted] };
      if (requestPath === verifyPath) return { shared_zones: [share] };
      if (requestPath.startsWith(`/zones/${otherZoneId}/shares?`))
        return { shared_zones: [] };
      if (
        requestPath ===
        `/zones/${zoneId}/recordsets?limit=11&sort_key=name&sort_dir=asc&name=*metrics*&type=A`
      ) {
        return {
          recordsets: [
            record,
            { ...record, id: shareId, name: "unrelated.example.test." },
          ],
        };
      }
      throw new Error(`Unexpected request: ${requestPath}`);
    });
    const result = await lookupSharedDesignateRecordsets(
      recipient,
      recordsetLookupSchema.parse({
        name: "Metrics",
        nameMatch: "contains",
        type: "A",
      }),
    );
    expect(result.recordsets).toEqual([{ ...record, zoneName: zone.name }]);
    expect(mocks.read).toHaveBeenCalledTimes(4);
  });

  it("pages forward and back across zones without using a marker in the wrong zone", async () => {
    const secondZone = { ...sharedZone, id: otherZoneId, name: "second.test." };
    const records = (
      count: number,
      container: typeof sharedZone,
      first: number,
    ) =>
      Array.from({ length: count }, (_, index) => ({
        ...recordset,
        id: `c86dba58-0043-4cc6-a1bb-${String(first + index).padStart(12, "0")}`,
        zone_id: container.id,
        name: `record-${index}.${container.name}`,
      }));
    const firstRows = records(8, sharedZone, 0);
    const secondRows = records(6, secondZone, 8);
    mocks.read.mockImplementation(async ({ path: requestPath }) => {
      const request = new URL(requestPath, "https://designate.example.test");
      if (request.pathname === "/zones")
        return { zones: [secondZone, sharedZone] };
      const [, , id, kind, detail] = request.pathname.split("/");
      if (kind === "shares")
        return { shared_zones: [{ ...share, zone_id: id }] };
      if (kind !== "recordsets")
        throw new Error(`Unexpected request: ${requestPath}`);
      const data = [...(id === zoneId ? firstRows : secondRows)];
      if (detail) return data.find(({ id }) => id === detail);
      if (request.searchParams.get("sort_dir") === "desc") data.reverse();
      const marker = request.searchParams.get("marker");
      const markerIndex = data.findIndex(({ id }) => id === marker);
      if (marker && markerIndex < 0)
        throw new Error("Marker from the wrong zone");
      return { recordsets: data.slice(markerIndex + 1) };
    });
    const filters = recordsetLookupSchema.parse({});
    const first = await lookupSharedDesignateRecordsets(recipient, filters);
    expect(first.recordsets.map(({ id }) => id)).toEqual(
      [...firstRows, ...secondRows.slice(0, 2)].map(({ id }) => id),
    );
    expect(first.next).toEqual({ zoneId: otherZoneId, id: secondRows[1].id });
    const second = await lookupSharedDesignateRecordsets(recipient, filters, {
      direction: "after",
      marker: first.next!,
    });
    expect(second.recordsets.map(({ id }) => id)).toEqual(
      secondRows.slice(2).map(({ id }) => id),
    );
    expect(second.next).toBeUndefined();
    const back = await lookupSharedDesignateRecordsets(recipient, filters, {
      direction: "before",
      marker: second.previous!,
    });
    expect(back).toEqual(first);
  });

  it("does not use a cursor for a share that has been revoked", async () => {
    mocks.read
      .mockResolvedValueOnce({ zones: [sharedZone] })
      .mockResolvedValueOnce({ shared_zones: [] });
    await expect(
      lookupSharedDesignateRecordsets(
        recipient,
        recordsetLookupSchema.parse({}),
        {
          direction: "after",
          marker: { zoneId, id: recordsetId },
        },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it.each([51, 100, 101])(
    "counts recordset pages, not access checks, when searching %i shared zones",
    async (zoneCount) => {
      const zones = Array.from({ length: zoneCount }, (_, index) => {
        const suffix = String(index).padStart(12, "0");
        return {
          ...sharedZone,
          id: `c86dba58-0043-4cc6-a1bb-${suffix}`,
          name: `zone-${suffix}.test.`,
        };
      });
      const lastZone = zones.at(-1)!;
      const lastRecord = {
        ...recordset,
        zone_id: lastZone.id,
        name: `api.${lastZone.name}`,
      };
      const recordsetRequests: string[] = [];
      mocks.read.mockImplementation(async ({ path: requestPath }) => {
        const request = new URL(requestPath, "https://designate.example.test");
        if (request.pathname === "/zones") {
          if (request.searchParams.has("marker"))
            return { zones: zones.slice(100) };
          return {
            zones: zones.slice(0, 100),
            links:
              zones.length > 100
                ? { next: `/v2/zones?marker=${zones[99].id}` }
                : undefined,
          };
        }
        const [, , id, kind] = request.pathname.split("/");
        if (kind === "shares")
          return { shared_zones: [{ ...share, zone_id: id }] };
        if (kind === "recordsets") {
          recordsetRequests.push(id);
          return { recordsets: id === lastZone.id ? [lastRecord] : [] };
        }
        throw new Error(`Unexpected request: ${requestPath}`);
      });

      const lookup = lookupSharedDesignateRecordsets(
        recipient,
        recordsetLookupSchema.parse({ type: "A" }),
      );
      if (zoneCount > 100) {
        await expect(lookup).rejects.toThrow(
          "Designate recordset lookup exceeded the page limit",
        );
      } else {
        await expect(lookup).resolves.toMatchObject({
          recordsets: [{ ...lastRecord, zoneName: lastZone.name }],
          next: undefined,
        });
      }
      expect(recordsetRequests).toEqual(
        zones.slice(0, 100).map(({ id }) => id),
      );
    },
  );

  it("does not return buffered rows if the zone becomes unavailable midway through the search", async () => {
    const recordsetPath = `/v2/zones/${zoneId}/recordsets`;
    mocks.read
      .mockResolvedValueOnce({ zones: [sharedZone] })
      .mockResolvedValueOnce({ shared_zones: [share] })
      .mockResolvedValueOnce({
        recordsets: [recordset],
        links: { next: `${recordsetPath}?marker=${recordsetId}` },
      })
      .mockRejectedValueOnce(
        new OpenStackRequestError(403, "Share no longer visible"),
      );

    await expect(
      lookupSharedDesignateRecordsets(
        recipient,
        recordsetLookupSchema.parse({}),
      ),
    ).resolves.toMatchObject({ recordsets: [] });
  });

  it("rejects a recordset returned from outside the verified zone", async () => {
    mocks.read
      .mockResolvedValueOnce({ zones: [sharedZone] })
      .mockResolvedValueOnce({ shared_zones: [share] })
      .mockResolvedValueOnce({
        recordsets: [{ ...recordset, zone_id: otherZoneId }],
      });
    await expect(
      lookupSharedDesignateRecordsets(
        recipient,
        recordsetLookupSchema.parse({}),
      ),
    ).rejects.toThrow("Designate returned a recordset from another zone");
  });

  it("does not mistake the active project's own zone for an incoming share", async () => {
    mocks.read.mockResolvedValueOnce({ ...sharedZone, project_id: target });
    await expect(
      getIncomingDesignateZone(recipient, zoneId),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("keeps a recordset lookup in the verified shared zone", async () => {
    mockVerifiedZone();
    mocks.read.mockResolvedValueOnce({ recordsets: [recordset] });
    await expect(
      listIncomingDesignateZoneRecordsets(recipient, zoneId),
    ).resolves.toEqual({ zone, recordsets: [recordset] });
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/zones/${zoneId}/recordsets?limit=100`,
      }),
    );
  });

  it("continues to require ownership on the ordinary recordset path", async () => {
    mocks.read.mockResolvedValueOnce(sharedZone);
    await expect(
      listDesignateRecordsets(recipient, zoneId),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      ...create,
      fields: { name: "child", type: "NS", records: ["ns1.example.org."] },
    },
    update,
    remove,
  ])(
    "rejects $operation on a delegation in an incoming shared zone",
    async (input) => {
      mockVerifiedZone();
      if (input.operation !== "create")
        mocks.read.mockResolvedValueOnce({ ...recordset, type: "NS" });
      await expect(
        mutateDesignateRecordset(recipient, zoneId, input, shared),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["POST", create],
    ["PUT", update],
    ["DELETE", remove],
  ])(
    "allows %s only through the verified recipient project",
    async (method, input) => {
      mockVerifiedZone();
      if (method !== "POST") mocks.read.mockResolvedValueOnce(recordset);
      await expect(
        mutateDesignateRecordset(recipient, zoneId, input, shared),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method,
          scope: recipient,
          path: `/zones/${zoneId}/recordsets${method === "POST" ? "" : `/${recordsetId}`}`,
          invalidates: [`/dns/shared-zones/${zoneId}`],
        }),
      );
    },
  );

  it("returns a shared-zone removal receipt for the recipient-owned record only", async () => {
    mockVerifiedZone();
    mocks.read.mockResolvedValueOnce(recordset);
    await mutateDesignateRecordset(recipient, zoneId, remove, shared);
    const [{ transform }] = mocks.write.mock.calls[0];
    const accepted = { ...recordset, action: "DELETE", status: "PENDING", version: 2 };
    expect(transform(accepted, 202)).toEqual({
      name: recordset.name, recordsetId, zoneId, zoneAccess: "shared", operation: "delete",
    });
    expect(transform({ ...accepted, project_id: zone.project_id }, 202)).toBeNull();
  });

  it.each([create, update, remove])(
    "blocks all writes when the share was revoked",
    async (input) => {
      mocks.read
        .mockResolvedValueOnce(sharedZone)
        .mockResolvedValueOnce({ shared_zones: [] });
      await expect(
        mutateDesignateRecordset(recipient, zoneId, input, shared),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found" },
      });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each([update, remove])(
    "cannot use recipient access to change the owner's record",
    async (input) => {
      mockVerifiedZone();
      mocks.read.mockResolvedValueOnce({
        ...recordset,
        project_id: zone.project_id,
      });
      await expect(
        mutateDesignateRecordset(recipient, zoneId, input, shared),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found" },
      });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it("does not list or mutate a zone merely because Designate returned shared=true", async () => {
    mocks.read
      .mockResolvedValueOnce(sharedZone)
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"));
    await expect(
      listIncomingDesignateZoneRecordsets(recipient, zoneId),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
});
