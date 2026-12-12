import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
  DesignateRecordsetCursorError,
  getDesignateProjectLimits,
  getDesignateRecordsetStatus,
  getDesignateZone,
  getDesignateZoneCreateStatus,
  getDesignateZoneDeleteStatus,
  listDesignateRecordsets,
  listDesignateZoneNameservers,
  listDesignateZones,
  lookupDesignateRecordsets,
  mutateDesignateZone,
  mutateDesignateRecordset,
} from "./designate-server";
import { OpenStackRequestError } from "./request";
import { listDesignateAddressMatchesAction } from "./designate-address-match-actions";
import { MAX_DESIGNATE_ADDRESS_MATCHES } from "./designate-address-matches";

const endpoint = "https://dns.example.test/prefix/";
const scope = {
  projectId: "46c46c4d397f48728e0affe7c1fe5c40",
  regionId: "RegionOne",
};
const firstId = "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
const secondId = "2150b1bf-dee2-4221-9d85-11f7886fb15f";
const recordId = "f7b10e9b-0cae-4a91-b162-562bc6096648";
const zone = {
  id: firstId,
  project_id: "46c46c4d-397f-4872-8e0a-ffe7c1fe5c40",
  name: "example.test.",
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
  ttl: 3600,
};
const recordset = {
  id: recordId,
  zone_id: firstId,
  name: "mail.example.test.",
  type: "MX",
  ttl: null,
  status: "ACTIVE",
  action: "NONE",
  description: "Mail exchangers",
  records: ["10 mx1.example.test.", "20 mx2.example.test."],
};
function numberedRecordset(index: number) {
  const number = String(index).padStart(2, "0");
  return {
    ...recordset,
    project_id: zone.project_id,
    id: `00000000-0000-4000-8000-${number.padStart(12, "0")}`,
    name: `host-${number}.example.test.`,
  };
}
const projectRecordsetsPath = "/v2/recordsets?limit=11&sort_key=name";

describe("Designate project reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "scoped-token",
    });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.getServiceEndpoint.mockResolvedValue(endpoint);
    mocks.executeOpenStackMutation.mockResolvedValue({
      ok: true,
      status: "success",
      data: null,
      message: "Change requested.",
      scope,
    });
  });

  it("uses the region's catalog endpoint, preserving v2 exactly once for either catalog layout", async () => {
    for (const [url, path] of [
      [endpoint, "/v2/zones?limit=100"],
      [`${endpoint}v2/`, "/zones?limit=100"],
    ]) {
      mocks.getServiceEndpoint.mockResolvedValueOnce(url);
      mocks.openstackRequest.mockResolvedValueOnce({ zones: [] });
      await expect(listDesignateZones(scope)).resolves.toEqual([]);
      expect(mocks.openstackRequest).toHaveBeenLastCalledWith({
        regionId: scope.regionId,
        serviceType: "dns",
        serviceName: "designate",
        endpointOverride: url,
        path,
        errorMode: "throw",
      });
    }
    expect(mocks.getServiceEndpoint).toHaveBeenCalledWith(
      scope.regionId,
      "dns",
      "designate",
      "scoped-token",
    );
  });

  it("returns only exact address matches with an owned zone link and keeps failures separate", async () => {
    const owned = {
      ...recordset,
      project_id: zone.project_id,
      name: "host.example.test.",
      type: "A",
      records: ["192.0.2.1"],
    };
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      const { pathname, searchParams } = new URL(path, endpoint);
      if (pathname === "/v2/zones") return { zones: [zone] };
      if (searchParams.get("type") === "AAAA") {
        expect(searchParams.has("data")).toBe(false);
        return {
          recordsets: [
            { ...owned, type: "AAAA", records: ["2001:0db8:0:0:0:0:0:1"] },
          ],
        };
      }
      if (searchParams.get("data") === "192.0.2.3")
        throw new Error("Unavailable");
      return {
        recordsets: [
          owned,
          { ...owned, id: secondId, project_id: "another-project" },
          { ...owned, id: secondId, zone_id: secondId },
          { ...owned, id: secondId, name: "other.example.test." },
          { ...owned, id: secondId, records: ["192.0.2.4"] },
        ],
      };
    });
    const address = (value: string) => ({
      name: "Host.Example.Test",
      address: value,
    });
    const match = {
      id: recordId,
      status: "ACTIVE",
      zoneId: zone.id,
      zoneName: zone.name,
    };
    await expect(
      listDesignateAddressMatchesAction(scope, [
        address("192.0.2.1"),
        address("192.0.2.2"),
        address("192.0.2.3"),
        address("2001:db8::1"),
        address("2001:0db8:0:0:0:0:0:1"),
      ]),
    ).resolves.toEqual({
      "host.example.test./192.0.2.1": { recordsets: [match], more: false },
      "host.example.test./192.0.2.2": { recordsets: [], more: false },
      "host.example.test./192.0.2.3": null,
      "host.example.test./2001:db8::1": { recordsets: [match], more: false },
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(5);
    expect(mocks.getServiceEndpoint).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid batches and active scope mismatches before querying Designate", async () => {
    const valid = { name: "host.example.test.", address: "192.0.2.1" };
    for (const pairs of [
      [],
      [{ ...valid, name: "" }],
      [{ ...valid, name: "*.example.test." }],
      [{ ...valid, address: "" }],
      Array(MAX_DESIGNATE_ADDRESS_MATCHES + 1).fill(valid),
    ]) {
      await expect(
        listDesignateAddressMatchesAction(scope, pairs),
      ).rejects.toThrow();
    }
    for (const otherScope of [
      { ...scope, regionId: "RegionTwo" },
      { ...scope, projectId: "another-project" },
    ]) {
      await expect(
        listDesignateAddressMatchesAction(otherScope, [valid]),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("searches on the project endpoint and checks both record and zone ownership", async () => {
    const owned = {
      ...recordset,
      project_id: zone.project_id,
      zone_name: "ignore.test.",
    };
    mocks.getServiceEndpoint.mockResolvedValueOnce(`${endpoint}v2/`);
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [
          owned,
          { ...owned, project_id: "another-project" },
          { ...owned, project_id: undefined },
          { ...owned, zone_id: secondId },
          { ...owned, name: "nonmatch.example.test." },
          { ...owned, type: "TXT" },
        ],
      })
      .mockResolvedValueOnce({
        zones: [zone, { ...zone, id: secondId, project_id: "another-project" }],
      });

    await expect(
      lookupDesignateRecordsets(scope, { name: recordset.name, type: "MX" }),
    ).resolves.toEqual({
      recordsets: [
        { ...recordset, project_id: zone.project_id, zoneName: zone.name },
      ],
      previous: undefined,
      next: undefined,
    });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: "/recordsets?limit=11&sort_key=name&sort_dir=asc&name=mail.example.test.&type=MX",
      }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: "/zones?limit=100" }),
    );
  });

  it("uses a native name fragment and keeps results literal and project-owned", async () => {
    const owned = {
      ...recordset,
      project_id: zone.project_id,
      name: "_sip._tcp.example.test.",
      type: "SRV",
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [
          owned,
          { ...owned, name: "xsip._tcp.example.test." },
          { ...owned, project_id: "another-project" },
          { ...owned, zone_id: secondId },
        ],
      })
      .mockResolvedValueOnce({ zones: [zone] });
    const result = await lookupDesignateRecordsets(scope, {
      name: "_sip",
      nameMatch: "contains",
      type: "SRV",
    });
    expect(result.recordsets).toEqual([{ ...owned, zoneName: zone.name }]);
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&name=*_sip*&type=SRV`,
      }),
    );
  });

  it("drops a partial-search cursor when its record no longer matches", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce({ ...recordset, project_id: zone.project_id });
    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "api", nameMatch: "contains", type: "all" },
        { direction: "after", marker: { zoneId: firstId, id: recordId } },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("does not fetch zones if the recordset lookup has no matches", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ recordsets: [] });
    await expect(
      lookupDesignateRecordsets(scope, { name: "", type: "PTR" }),
    ).resolves.toEqual({
      recordsets: [],
      previous: undefined,
      next: undefined,
    });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&type=PTR`,
      }),
    );
  });

  it("finds legacy SPF records without treating TXT as an equivalent type", async () => {
    const spf = {
      ...recordset,
      project_id: zone.project_id,
      name: zone.name,
      type: "SPF",
      records: ['"v=spf1 -all"'],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [spf, { ...spf, id: secondId, type: "TXT" }],
      })
      .mockResolvedValueOnce({ zones: [zone] });

    await expect(
      lookupDesignateRecordsets(scope, { name: zone.name, type: "SPF" }),
    ).resolves.toMatchObject({
      recordsets: [{ ...spf, zoneName: zone.name }],
      previous: undefined,
      next: undefined,
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&name=example.test.&type=SPF`,
      }),
    );
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("fills the first page from sparse upstream pages without exposing a foreign cursor", async () => {
    const records = Array.from({ length: 11 }, (_, i) =>
      numberedRecordset(i + 1),
    );
    const excluded = { ...numberedRecordset(30), zone_id: secondId };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [...records.slice(0, 7), excluded],
        links: {
          next: `${endpoint}v2/recordsets?marker=${excluded.id}&type=TXT`,
        },
      })
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce({ recordsets: records.slice(7) });

    const page = await lookupDesignateRecordsets(scope, {
      name: "",
      type: "MX",
    });

    expect(page.recordsets.map(({ id }) => id)).toEqual(
      records.slice(0, 10).map(({ id }) => id),
    );
    expect(page.previous).toBeUndefined();
    expect(page.next).toEqual({ zoneId: firstId, id: records[9].id });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&type=MX&marker=${excluded.id}`,
      }),
    );
  });

  it("preserves filters when requesting the last page after an owned marker", async () => {
    const marker = numberedRecordset(10);
    const records = [numberedRecordset(11), numberedRecordset(12)];
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(marker)
      .mockResolvedValueOnce({ recordsets: [marker, ...records] });

    const page = await lookupDesignateRecordsets(
      scope,
      { name: "", type: "MX" },
      { direction: "after", marker: { zoneId: firstId, id: marker.id } },
    );
    expect(page.recordsets.map(({ id }) => id)).toEqual(
      records.map(({ id }) => id),
    );
    expect(page.previous).toEqual({ zoneId: firstId, id: records[0].id });
    expect(page.next).toBeUndefined();
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        path: `/v2/zones/${firstId}/recordsets/${marker.id}`,
      }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&type=MX&marker=${marker.id}`,
      }),
    );
  });

  it("uses the IPv4 data filter and preserves every address in a matching recordset", async () => {
    const address = "192.0.2.10";
    const match = {
      ...numberedRecordset(1),
      type: "A",
      records: ["192.0.2.11", address],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [
          match,
          { ...match, id: recordId, records: ["192.0.2.100"] },
          { ...match, id: secondId, type: "TXT" },
        ],
      })
      .mockResolvedValueOnce({ zones: [zone] });

    await expect(
      lookupDesignateRecordsets(scope, {
        name: match.name,
        type: "all",
        address,
      }),
    ).resolves.toEqual({
      recordsets: [{ ...match, zoneName: zone.name }],
      previous: undefined,
      next: undefined,
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=asc&name=${match.name}&type=A&data=${address}`,
      }),
    );
  });

  it("finds equivalent IPv6 values across sparse AAAA pages without changing their text", async () => {
    const expanded = "2001:0DB8:0000:0000:0000:0000:0000:0010";
    const mismatch = {
      ...numberedRecordset(1),
      type: "AAAA",
      records: ["2001:db8::100"],
    };
    const match = {
      ...numberedRecordset(2),
      type: "AAAA",
      records: [expanded],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [mismatch],
        links: { next: `${endpoint}v2/recordsets?marker=${mismatch.id}` },
      })
      .mockResolvedValueOnce({ recordsets: [match] })
      .mockResolvedValueOnce({ zones: [zone] });

    await expect(
      lookupDesignateRecordsets(scope, {
        name: "",
        type: "all",
        address: "2001:db8::10",
      }),
    ).resolves.toEqual({
      recordsets: [{ ...match, zoneName: zone.name }],
      previous: undefined,
      next: undefined,
    });
    const path =
      "/v2/recordsets?limit=100&sort_key=name&sort_dir=asc&type=AAAA";
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: `${path}&marker=${mismatch.id}` }),
    );
  });

  it("rejects a page cursor if the boundary record lost the searched address", async () => {
    const marker = {
      ...numberedRecordset(10),
      type: "A",
      records: ["192.0.2.11"],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(marker);

    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "", type: "A", address: "192.0.2.10" },
        { direction: "after", marker: { zoneId: firstId, id: marker.id } },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("finds recordset errors even when the searched address belongs to a different member record", async () => {
    const address = "192.0.2.10";
    const active = { ...numberedRecordset(1), type: "A", records: [address] };
    const pending = { ...active, id: recordId, status: "PENDING" };
    const error = {
      ...numberedRecordset(2),
      type: "A",
      status: "ERROR",
      action: "UPDATE",
      records: [address, "192.0.2.11"],
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        recordsets: [active, pending],
        links: { next: `${endpoint}v2/recordsets?marker=${pending.id}` },
      })
      .mockResolvedValueOnce({ recordsets: [error] })
      .mockResolvedValueOnce({ zones: [zone] });

    await expect(
      lookupDesignateRecordsets(scope, {
        name: "",
        type: "all",
        address,
        status: "ERROR",
      }),
    ).resolves.toEqual({
      recordsets: [{ ...error, zoneName: zone.name }],
      previous: undefined,
      next: undefined,
    });
    const path = `/v2/recordsets?limit=100&sort_key=name&sort_dir=asc&type=A&data=${address}`;
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: `${path}&marker=${pending.id}` }),
    );
  });

  it("includes recordsets that Designate reports active even without member records", async () => {
    const active = { ...numberedRecordset(1), records: [] };
    mocks.openstackRequest
      .mockResolvedValueOnce({ recordsets: [active] })
      .mockResolvedValueOnce({ zones: [zone] });

    await expect(
      lookupDesignateRecordsets(scope, {
        name: "",
        type: "all",
        status: "ACTIVE",
      }),
    ).resolves.toMatchObject({
      recordsets: [{ ...active, zoneName: zone.name }],
    });
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: "/v2/recordsets?limit=100&sort_key=name&sort_dir=asc",
      }),
    );
  });

  it("uses native pending filtering but continues short pages and checks the aggregate state", async () => {
    const first = { ...numberedRecordset(1), status: "PENDING" };
    const mixed = { ...numberedRecordset(2), status: "ERROR" };
    const last = { ...numberedRecordset(3), status: "PENDING" };
    mocks.openstackRequest
      .mockResolvedValueOnce({ recordsets: [first, mixed] })
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce({ recordsets: [last] })
      .mockResolvedValueOnce({ recordsets: [] });

    await expect(
      lookupDesignateRecordsets(scope, {
        name: "",
        type: "all",
        status: "PENDING",
      }),
    ).resolves.toEqual({
      recordsets: [first, last].map((record) => ({
        ...record,
        zoneName: zone.name,
      })),
      previous: undefined,
      next: undefined,
    });
    const path =
      "/v2/recordsets?limit=100&sort_key=name&sort_dir=asc&status=PENDING";
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ path: `${path}&marker=${mixed.id}` }),
    );
    expect(mocks.openstackRequest).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ path: `${path}&marker=${last.id}` }),
    );
  });

  it("rejects a pending page cursor that has since become active", async () => {
    const marker = numberedRecordset(10);
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(marker);

    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "", type: "all", status: "PENDING" },
        { direction: "after", marker: { zoneId: firstId, id: marker.id } },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("moves backward with descending lookup and presents the rows in ascending order", async () => {
    const marker = numberedRecordset(22);
    const records = Array.from({ length: 11 }, (_, i) =>
      numberedRecordset(21 - i),
    );
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(marker)
      .mockResolvedValueOnce({ recordsets: records });

    const page = await lookupDesignateRecordsets(
      scope,
      { name: "", type: "all" },
      { direction: "before", marker: { zoneId: firstId, id: marker.id } },
    );
    expect(page.recordsets.map(({ id }) => id)).toEqual(
      records
        .slice(0, 10)
        .reverse()
        .map(({ id }) => id),
    );
    expect(page.previous).toEqual({ zoneId: firstId, id: records[9].id });
    expect(page.next).toEqual({ zoneId: firstId, id: records[0].id });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `${projectRecordsetsPath}&sort_dir=desc&marker=${marker.id}`,
      }),
    );
  });

  it("does not submit a cursor from a zone outside the active project", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      zones: [{ ...zone, id: secondId, project_id: "another-project" }],
    });
    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "", type: "all" },
        { direction: "after", marker: { zoneId: secondId, id: recordId } },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("rejects a cursor from a different filter before querying the project list", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(numberedRecordset(10));
    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "", type: "PTR" },
        {
          direction: "after",
          marker: { zoneId: firstId, id: numberedRecordset(10).id },
        },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it("handles deletion of the marker between verification and the page read", async () => {
    const marker = numberedRecordset(10);
    mocks.openstackRequest
      .mockResolvedValueOnce({ zones: [zone] })
      .mockResolvedValueOnce(marker)
      .mockRejectedValueOnce(new OpenStackRequestError(400, "Invalid marker"));
    await expect(
      lookupDesignateRecordsets(
        scope,
        { name: "", type: "all" },
        { direction: "after", marker: { zoneId: firstId, id: marker.id } },
      ),
    ).rejects.toBeInstanceOf(DesignateRecordsetCursorError);
  });

  it("rejects a stale project before issuing a project-wide lookup", async () => {
    await expect(
      lookupDesignateRecordsets(
        { ...scope, projectId: "another-project" },
        { name: "", type: "all" },
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([
    [endpoint, "/v2/limits"],
    [`${endpoint}v2/`, "/limits"],
  ])(
    "reads project limits from the scoped Designate endpoint %s",
    async (url, path) => {
      const limits = {
        max_zones: 0,
        max_zone_recordsets: -1,
        max_zone_records: 500,
        max_recordset_records: 20,
        min_ttl: null,
        max_zone_name_length: 255,
        max_recordset_name_length: 255,
      };
      mocks.getServiceEndpoint.mockResolvedValueOnce(url);
      mocks.openstackRequest.mockResolvedValueOnce({
        ...limits,
        max_page_limit: 1000,
      });
      await expect(getDesignateProjectLimits(scope)).resolves.toEqual(limits);
      expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith({
        serviceType: "dns",
        serviceName: "designate",
        regionId: scope.regionId,
        endpointOverride: url,
        path,
        errorMode: "throw",
      });
    },
  );

  it("preserves absent limits without inventing a zero value", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ min_ttl: 0, max_zones: 10 });
    await expect(getDesignateProjectLimits(scope)).resolves.toEqual({
      min_ttl: 0,
      max_zones: 10,
    });
  });

  it.each([
    null,
    {},
    { max_zones: "10" },
    { max_zone_records: 2.5 },
    { min_ttl: -1 },
  ])("rejects an unusable project limits payload %#", async (limits) => {
    mocks.openstackRequest.mockResolvedValueOnce(limits);
    await expect(getDesignateProjectLimits(scope)).rejects.toThrow();
  });

  it("does not fetch limits for a different project", async () => {
    await expect(
      getDesignateProjectLimits({ ...scope, projectId: "another-project" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("reads all pages, filters foreign zones, and never forwards pagination origins or extra parameters", async () => {
    const versionedZone = { ...zone, version: 3 };
    mocks.openstackRequest
      .mockResolvedValueOnce({
        zones: [{ ...zone, id: secondId, project_id: "another-project" }],
        links: {
          next: `https://elsewhere.test/prefix/v2/zones?marker=${secondId}&all_projects=true&limit=1`,
        },
      })
      .mockResolvedValueOnce({ zones: [versionedZone], links: { next: null } });
    await expect(listDesignateZones(scope)).resolves.toEqual([versionedZone]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        endpointOverride: endpoint,
        path: `/v2/zones?limit=100&marker=${secondId}`,
      }),
    );
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it.each([
    `/v2/recordsets?marker=${secondId}`,
    "/v2/zones?marker=invalid",
    `/v2/zones?marker=${secondId}&marker=${firstId}`,
  ])("rejects malformed or wrong-collection pagination: %s", async (next) => {
    mocks.openstackRequest.mockResolvedValueOnce({
      zones: [zone],
      links: { next },
    });
    await expect(listDesignateZones(scope)).rejects.toThrow(
      "Invalid Designate pagination link",
    );
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it("stops a repeated marker instead of looping or returning partial rows", async () => {
    mocks.openstackRequest.mockResolvedValue({
      zones: [zone],
      links: { next: `?marker=${secondId}` },
    });
    await expect(listDesignateZones(scope)).rejects.toThrow(
      "Invalid Designate pagination link",
    );
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(2);
  });

  it.each([
    { ...scope, regionId: "RegionTwo" },
    { ...scope, projectId: "another-project" },
  ])(
    "rejects changed project or region before the catalog lookup",
    async (requested) => {
      await expect(listDesignateZones(requested)).rejects.toMatchObject({
        status: 403,
      });
      expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    },
  );

  it("does not contact Designate when disabled by deployment policy", async () => {
    mocks.getServicePolicy.mockReturnValue({
      ...defaultServicePolicy,
      disabledServices: ["dns"],
    });
    await expect(listDesignateZones(scope)).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("does not present an unavailable endpoint or malformed payload as an empty list", async () => {
    mocks.getServiceEndpoint.mockResolvedValueOnce(null);
    await expect(listDesignateZones(scope)).rejects.toMatchObject({
      status: 503,
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({ unexpected: [] });
    await expect(listDesignateZones(scope)).rejects.toThrow();
  });

  it("reads the exact owned zone and refuses to query recordsets for a foreign zone", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(zone);
    await expect(getDesignateZone(scope, firstId)).resolves.toEqual(zone);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `/v2/zones/${firstId}` }),
    );
    mocks.openstackRequest
      .mockClear()
      .mockResolvedValueOnce({ ...zone, project_id: "another-project" });
    await expect(listDesignateRecordsets(scope, firstId)).rejects.toMatchObject(
      { status: 404 },
    );
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it.each([
    ["PRIMARY", "PENDING", "CREATE", "pending"],
    ["PRIMARY", "ACTIVE", "CREATE", "pending"],
    ["PRIMARY", "ACTIVE", "NONE", "succeeded"],
    ["SECONDARY", "ACTIVE", "NONE", "succeeded"],
    ["PRIMARY", "ERROR", "CREATE", "failed"],
    ["PRIMARY", "ERROR", "UPDATE", "pending"],
    ["PRIMARY", "ERROR", "DELETE", "pending"],
  ])("observes %s %s/%s as %s", async (type, status, action, expected) => {
    const versioned = `${endpoint}v2/`;
    mocks.getServiceEndpoint.mockResolvedValueOnce(versioned);
    mocks.openstackRequest.mockResolvedValueOnce({
      ...zone,
      type,
      status,
      action,
      email: "private@example.test",
    });
    const result = await getDesignateZoneCreateStatus(
      scope,
      firstId.toUpperCase(),
    );
    expect(result).toMatchObject({ ok: true, data: expected, scope });
    expect(JSON.stringify(result)).not.toContain("private@example.test");
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `/zones/${firstId}`,
        endpointOverride: versioned,
        regionId: scope.regionId,
      }),
    );
  });

  it.each([{ id: secondId }, { project_id: "another-project", shared: true }])(
    "does not settle creation for a mismatched or shared zone (%j)",
    async (override) => {
      mocks.openstackRequest.mockResolvedValueOnce({ ...zone, ...override });
      await expect(
        getDesignateZoneCreateStatus(scope, firstId),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "service-unavailable", retryable: true },
      });
    },
  );

  it("does not read zone creation status with invalid ID, changed scope or disabled DNS", async () => {
    await expect(
      getDesignateZoneCreateStatus(scope, "invalid"),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    await expect(
      getDesignateZoneCreateStatus(
        { ...scope, regionId: "RegionTwo" },
        firstId,
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mocks.getServicePolicy.mockReturnValue({
      ...defaultServicePolicy,
      disabledServices: ["dns"],
    });
    await expect(
      getDesignateZoneCreateStatus(scope, firstId),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", retryable: false },
    });
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([
    [404, "service-unavailable", true],
    [403, "permission-denied", false],
  ])(
    "treats a %s read as unverified, not failed",
    async (status, code, retryable) => {
      mocks.openstackRequest.mockRejectedValueOnce(
        new OpenStackRequestError(status, "read failed"),
      );
      await expect(
        getDesignateZoneCreateStatus(scope, firstId),
      ).resolves.toMatchObject({
        ok: false,
        error: { code, retryable },
      });
    },
  );

  it("preserves auth redirects during creation readback", async () => {
    mocks.openstackRequest.mockImplementationOnce(() =>
      redirect("/auth/refresh"),
    );
    await expect(
      getDesignateZoneCreateStatus(scope, firstId),
    ).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });

  it.each([
    ["PRIMARY", "PENDING", "DELETE", "pending"],
    ["PRIMARY", "ACTIVE", "NONE", "pending"],
    ["PRIMARY", "ERROR", "UPDATE", "pending"],
    ["PRIMARY", "ERROR", "DELETE", "failed"],
    ["PRIMARY", "DELETED", "DELETE", "pending"],
    ["SECONDARY", "DELETED", "NONE", "succeeded"],
  ] as const)("checks deletion of a %s zone in %s/%s as %s", async (type, status, action, data) => {
    mocks.openstackRequest.mockResolvedValueOnce({ ...zone, type, status, action, email: "private@example.test" });
    const result = await getDesignateZoneDeleteStatus(scope, firstId.toUpperCase(), zone.name);
    expect(result).toMatchObject({ ok: true, data, message: "DNS zone deletion status checked." });
    expect(JSON.stringify(result)).not.toContain("private@example.test");
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: `/v2/zones/${firstId}`, regionId: scope.regionId,
    }));
  });

  it.each([{ id: secondId }, { name: "different.test." }, { project_id: "another-project", shared: true }])(
    "does not fall back to inventory for a detail identity mismatch (%j)", async (changes) => {
      mocks.openstackRequest.mockResolvedValueOnce({ ...zone, status: "DELETED", action: "NONE", ...changes });
      await expect(getDesignateZoneDeleteStatus(scope, firstId, zone.name)).resolves.toMatchObject({
        ok: false, error: { code: "not-found", retryable: false },
      });
      expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    },
  );

  it("uses the immutable original zone name across pages and does not confuse it with a replacement UUID", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(404, "not found"))
      .mockResolvedValueOnce({ zones: [{ ...zone, id: secondId }], links: {
        next: `https://example.test/other/v2/zones?marker=${secondId}&name=not-used.test.`,
      } })
      .mockResolvedValueOnce({ zones: [] });
    await expect(getDesignateZoneDeleteStatus(scope, firstId, zone.name)).resolves.toMatchObject({
      ok: true, data: "succeeded", scope,
    });
    expect(mocks.openstackRequest.mock.calls.map(([{ path }]) => path)).toEqual([
      `/v2/zones/${firstId}`,
      "/v2/zones?name=example.test.&limit=100",
      `/v2/zones?name=example.test.&limit=100&marker=${secondId}`,
    ]);
  });

  it("keeps a detail 404 pending when the target is still in the inventory", async () => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(404, "not found"))
      .mockResolvedValueOnce({ zones: [{ ...zone, status: "PENDING", action: "DELETE" }] });
    await expect(getDesignateZoneDeleteStatus(scope, firstId, zone.name)).resolves.toMatchObject({
      ok: true, data: "pending",
    });
  });

  it.each([
    { something_else: [] },
    { zones: [{ ...zone, id: secondId, name: "invalid-filter.test." }] },
    { zones: [], links: { next: "https://example.test/v2/zones?marker=invalid" } },
  ])("cannot confirm absence from a malformed or unfiltered inventory (%j)", async (inventory) => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(404, "not found"))
      .mockResolvedValueOnce(inventory);
    await expect(getDesignateZoneDeleteStatus(scope, firstId, zone.name)).resolves.toMatchObject({
      ok: false, error: { retryable: false },
    });
  });

  it.each([
    [401, "permission-denied", false],
    [403, "permission-denied", false],
    [404, "service-unavailable", true],
    [503, "service-unavailable", true],
  ])("does not confirm absence when the inventory returns HTTP %s", async (status, code, retryable) => {
    mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(404, "not found"))
      .mockRejectedValueOnce(new OpenStackRequestError(status, "private upstream detail"));
    const result = await getDesignateZoneDeleteStatus(scope, firstId, zone.name);
    expect(result).toMatchObject({ ok: false, error: { code, retryable } });
    expect(JSON.stringify(result)).not.toContain("private upstream detail");
  });

  it("rejects a wildcard or changed project before consulting Designate", async () => {
    await expect(getDesignateZoneDeleteStatus(scope, firstId, "*.example.test.")).resolves.toMatchObject({
      ok: false, error: { code: "validation-failed" },
    });
    await expect(getDesignateZoneDeleteStatus({ ...scope, projectId: "another-project" }, firstId, zone.name)).resolves.toMatchObject({
      ok: false, error: { code: "context-changed" },
    });
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("shares the zone version with list edits but keeps other optional properties in details", async () => {
    const secondary = {
      ...zone,
      type: "SECONDARY",
      pool_id: secondId,
      version: 3,
      shared: false,
      transferred_at: "2026-11-30T06:00:00.000000",
      masters: ["192.0.2.1:53", "[2001:db8::1]:5353"],
      attributes: { tier: "test" },
    };
    mocks.openstackRequest
      .mockResolvedValueOnce(secondary)
      .mockResolvedValueOnce({ zones: [secondary] });
    await expect(getDesignateZone(scope, firstId)).resolves.toEqual(secondary);
    await expect(listDesignateZones(scope)).resolves.toEqual([
      { ...zone, type: "SECONDARY", version: 3 },
    ]);
  });

  it("reads authoritative nameservers by priority and preserves DNS hostnames verbatim", async () => {
    const first = { hostname: "ns1.example.test.", priority: 10 };
    const second = { hostname: "ns2.example.test.", priority: 20 };
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ nameservers: [second, first] });
    await expect(listDesignateZoneNameservers(scope, firstId)).resolves.toEqual(
      [first, second],
    );
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `/v2/zones/${firstId}/nameservers` }),
    );
  });

  it("does not request nameservers for a zone owned by another project", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      ...zone,
      project_id: "another-project",
    });
    await expect(
      listDesignateZoneNameservers(scope, firstId),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it("distinguishes no nameservers from an invalid nameserver payload", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ nameservers: [] })
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ nameservers: [{ priority: 10 }] });
    await expect(listDesignateZoneNameservers(scope, firstId)).resolves.toEqual(
      [],
    );
    await expect(
      listDesignateZoneNameservers(scope, firstId),
    ).rejects.toThrow();
  });

  it("rejects invalid IDs before reading and checks that the returned zone ID matches", async () => {
    await expect(
      getDesignateZone(scope, "../recordsets"),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({ ...zone, id: secondId });
    await expect(getDesignateZone(scope, firstId)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("returns the selected zone's raw record values, including inherited TTL, and rejects mismatched records", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ recordsets: [recordset] });
    await expect(listDesignateRecordsets(scope, firstId)).resolves.toEqual([
      recordset,
    ]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/v2/zones/${firstId}/recordsets?limit=100`,
      }),
    );
    mocks.openstackRequest.mockResolvedValueOnce(zone).mockResolvedValueOnce({
      recordsets: [{ ...recordset, zone_id: secondId }],
    });
    await expect(listDesignateRecordsets(scope, firstId)).rejects.toThrow(
      "Designate returned a recordset from another zone",
    );
  });

  it("creates a primary zone on the scoped endpoint and leaves the TTL to Designate when omitted", async () => {
    const versioned = `${endpoint}v2/`;
    mocks.getServiceEndpoint.mockResolvedValueOnce(versioned);
    await mutateDesignateZone(scope, {
      operation: "create",
      fields: { name: " example.test ", email: "dns@example.test" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: "/zones",
        endpointOverride: versioned,
        scope,
        body: {
          name: "example.test.",
          type: "PRIMARY",
          email: "dns@example.test",
        },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(zone)).toEqual({ id: firstId, name: zone.name });
    expect(() => transform({ ...zone, name: "other.test." })).toThrow();
    expect(() => transform({ ...zone, type: "SECONDARY" })).toThrow();
    expect(() =>
      transform({ ...zone, project_id: "another-project" }),
    ).toThrow();
  });

  it.each([
    {
      operation: "create",
      fields: { name: "-example.test.", email: "dns@example.test" },
    },
    {
      operation: "create",
      fields: { name: "example.test.", email: "bad-email" },
    },
    {
      operation: "create",
      fields: {
        name: "example.test.",
        email: "dns@example.test",
        type: "SECONDARY",
      },
    },
    {
      operation: "create",
      fields: {
        name: "example.test.",
        email: "dns@example.test",
        project_id: "foreign",
      },
    },
    {
      operation: "create",
      fields: {
        name: "example.test.",
        email: "dns@example.test",
        ttl: 2_147_483_648,
      },
    },
    { operation: "update", zoneId: firstId, fields: { ttl: 1.5 } },
    {
      operation: "update",
      zoneId: firstId,
      fields: { description: "x".repeat(161) },
    },
    { operation: "update", zoneId: firstId, fields: { name: "renamed.test." } },
    { operation: "update", zoneId: firstId, fields: {} },
    { operation: "delete", zoneId: "../zones", confirmation: zone.name },
    { operation: "delete", zoneId: firstId },
    { operation: "delete", zoneId: firstId, confirmation: "" },
  ])(
    "rejects invalid mutation payload %# before contacting Designate",
    async (input) => {
      await expect(mutateDesignateZone(scope, input)).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...scope, regionId: "RegionTwo" },
    { ...scope, projectId: "another-project" },
  ])(
    "rejects a stale session scope before requesting a write",
    async (requested) => {
      await expect(
        mutateDesignateZone(requested, {
          operation: "delete",
          zoneId: firstId,
          confirmation: zone.name,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "context-changed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
      expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
    },
  );

  it("honors the DNS deployment policy for mutations", async () => {
    mocks.getServicePolicy.mockReturnValue({
      ...defaultServicePolicy,
      disabledServices: ["dns"],
    });
    await expect(
      mutateDesignateZone(scope, {
        operation: "create",
        fields: { name: "example.test.", email: "dns@example.test" },
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
  });

  it("updates only submitted settings, preserving zero TTL and clearing the description", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({ ...zone, version: 3 });
    await mutateDesignateZone(scope, {
      operation: "update",
      zoneId: firstId,
      version: 3,
      fields: { ttl: 0, description: " " },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PATCH",
        path: `/v2/zones/${firstId}`,
        body: { ttl: 0, description: null },
        invalidates: ["/dns", "/dns/zones", `/dns/zones/${firstId}`],
      }),
    );
  });

  it.each([
    [{ ...zone, project_id: "another-project" }, "not-found"],
    [{ ...zone, id: secondId }, "not-found"],
    [{ ...zone, type: "SECONDARY" }, "validation-failed"],
    [{ ...zone, status: "PENDING", action: "CREATE" }, "conflict"],
    [{ ...zone, version: 4 }, "conflict"],
  ] as const)(
    "does not update an inaccessible, unsupported, or changed zone",
    async (current, code) => {
      mocks.openstackRequest.mockResolvedValueOnce(current);
      await expect(
        mutateDesignateZone(scope, {
          operation: "update",
          zoneId: firstId,
          version: 3,
          fields: { email: "dns@example.test" },
        }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("checks ownership and provisioning before issuing an ordinary delete", async () => {
    const input = {
      operation: "delete",
      zoneId: firstId,
      confirmation: zone.name,
    };
    mocks.openstackRequest
      .mockResolvedValueOnce({ ...zone, project_id: "another-project" })
      .mockResolvedValueOnce({ ...zone, status: "PENDING", action: "UPDATE" })
      .mockResolvedValueOnce(zone);
    await expect(mutateDesignateZone(scope, input)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    await expect(mutateDesignateZone(scope, input)).resolves.toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    await mutateDesignateZone(scope, input);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/v2/zones/${firstId}`,
        body: undefined,
        invalidates: ["/dns", "/dns/zones", `/dns/zones/${firstId}`],
        removedResource: { kind: "dns-zone", id: firstId },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform({ id: secondId, email: "private@example.test" })).toEqual({ id: firstId, name: zone.name });
  });

  it.each(["other.test.", "example.test", "Example.test.", "example.test. "])(
    "does not delete the zone with a nonmatching confirmation: %s",
    async (confirmation) => {
      mocks.openstackRequest.mockResolvedValueOnce(zone);
      await expect(
        mutateDesignateZone(scope, {
          operation: "delete",
          zoneId: firstId,
          confirmation,
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  const secondary = {
    ...zone,
    type: "SECONDARY",
    masters: ["192.0.2.10:5300"],
  };

  it("creates a secondary without SOA settings and verifies the returned zone", async () => {
    await mutateDesignateZone(scope, {
      operation: "create-secondary",
      fields: {
        name: "example.test",
        masters: [" 192.0.2.10:5300 ", "192.0.2.11:53"],
      },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: "/v2/zones",
        body: {
          name: "example.test.",
          type: "SECONDARY",
          masters: ["192.0.2.10:5300", "192.0.2.11"],
        },
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(secondary)).toEqual({ id: firstId, name: secondary.name });
    expect(() => transform(zone)).toThrow();
    expect(() => transform({ ...secondary, name: "other.test." })).toThrow();
    expect(() => transform({ ...secondary, project_id: "another" })).toThrow();
  });

  it.each(
    [
      [],
      ["192.0.2.10", "192.0.2.10:53"],
      ["192.0.2.10:65536"],
      ["192.0.2.10:0"],
      ["192.0.2.10:"],
      ["192.0.2.10:5300:53"],
      ["192.0.2.10/24"],
      ["[2001:db8::1]:5300"],
      ["https://192.0.2.10"],
    ].map((masters) => ({ masters })),
  )(
    "rejects malformed or duplicate primary servers: %j",
    async ({ masters }) => {
      await expect(
        mutateDesignateZone(scope, {
          operation: "create-secondary",
          fields: { name: zone.name, masters },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.getServiceEndpoint).not.toHaveBeenCalled();
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([{ email: "dns@example.test" }, { ttl: 300 }])(
    "rejects primary-only fields on secondary creation: %j",
    async (fields) => {
      await expect(
        mutateDesignateZone(scope, {
          operation: "create-secondary",
          fields: { ...fields, name: zone.name, masters: secondary.masters },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("requests a refresh without sending a payload or reporting transfer success", async () => {
    const versioned = `${endpoint}v2/`;
    mocks.getServiceEndpoint.mockResolvedValueOnce(versioned);
    mocks.openstackRequest.mockResolvedValueOnce(secondary);
    await mutateDesignateZone(scope, {
      operation: "refresh-secondary",
      zoneId: firstId,
    });
    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({ path: `/zones/${firstId}` }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        endpointOverride: versioned,
        path: `/zones/${firstId}/tasks/xfr`,
        body: undefined,
        successMessage: "Transfer check requested.",
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform(null)).toBeNull();
  });

  it.each([
    [zone, "validation-failed"],
    [{ ...secondary, masters: [] }, "validation-failed"],
    [{ ...secondary, project_id: "foreign" }, "not-found"],
    [{ ...secondary, id: secondId }, "not-found"],
    [{ ...secondary, status: "PENDING", action: "DELETE" }, "conflict"],
  ] as const)(
    "rejects an invalid or inaccessible refresh target %#",
    async (current, code) => {
      mocks.openstackRequest.mockResolvedValueOnce(current);
      await expect(
        mutateDesignateZone(scope, {
          operation: "refresh-secondary",
          zoneId: firstId,
        }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("requires the exact name when deleting the secondary copy", async () => {
    mocks.openstackRequest.mockResolvedValue(secondary);
    const input = { operation: "delete", zoneId: firstId };
    await expect(
      mutateDesignateZone(scope, { ...input, confirmation: "example.test" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    await mutateDesignateZone(scope, { ...input, confirmation: zone.name });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/v2/zones/${firstId}`,
        body: undefined,
      }),
    );
  });

  const standardRecordset = {
    ...recordset,
    project_id: zone.project_id,
    version: 3,
  };
  const ownedRecord = { ...standardRecordset, managed: false };
  const reverseZone = { ...zone, name: "2.0.192.in-addr.arpa." };
  const ptrRecord = {
    ...standardRecordset,
    type: "PTR",
    name: "42.2.0.192.in-addr.arpa.",
    records: ["host.example.org."],
  };
  const createRecord = {
    operation: "create",
    fields: {
      name: "www",
      type: "A",
      records: ["192.0.2.10", "192.0.2.11"],
      ttl: null,
    },
  };
  it("creates recordsets in an owned zone using the requested name and inherited TTL", async () => {
    const versioned = `${endpoint}v2/`;
    mocks.getServiceEndpoint.mockResolvedValueOnce(versioned);
    mocks.openstackRequest.mockResolvedValueOnce(zone);
    await mutateDesignateRecordset(scope, firstId, createRecord);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: `/zones/${firstId}/recordsets`,
        endpointOverride: versioned,
        scope,
        body: { ...createRecord.fields, name: "www.example.test." },
      }),
    );
  });

  it("extracts a provisioning receipt without returning record values", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(zone);
    await mutateDesignateRecordset(scope, firstId, createRecord);
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    const accepted = { ...ownedRecord, name: "www.example.test.", type: "A", version: 1 };
    expect(transform(accepted)).toEqual({
      recordsetId: recordId, name: accepted.name, zoneId: firstId, zoneAccess: "owned",
      version: 1, operation: "create",
    });
    for (const payload of [null, { ...accepted, name: "other.example.test." },
      { ...accepted, project_id: "other-project" }, { ...accepted, version: null }]) {
      expect(transform(payload)).toBeNull();
    }
  });

  it("only tracks an edit when Designate returns the target's next version", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(zone).mockResolvedValueOnce(ownedRecord);
    await mutateDesignateRecordset(scope, firstId, {
      operation: "update", recordsetId: recordId, version: 3, fields: { ttl: 300 },
    });
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform({ ...ownedRecord, version: 4, ttl: 300 })).toMatchObject({
      recordsetId: recordId, version: 4, operation: "update",
    });
    expect(transform(ownedRecord)).toBeNull();
    expect(transform({ ...ownedRecord, id: secondId, version: 4 })).toBeNull();
  });

  it("extracts a scoped removal receipt only from the exact Designate 202 response", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(zone).mockResolvedValueOnce(ownedRecord);
    await mutateDesignateRecordset(scope, firstId, { operation: "delete", recordsetId: recordId, version: 3 });
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    const accepted = { ...ownedRecord, status: "PENDING", action: "DELETE", version: 4, records: ["private-record"] };
    expect(transform(accepted, 202)).toEqual({
      recordsetId: recordId, name: ownedRecord.name, zoneId: firstId, zoneAccess: "owned", operation: "delete",
    });
    expect(transform(accepted, 204)).toBeNull();
    expect(transform(null, 202)).toBeNull();
    for (const changes of [
      { id: secondId }, { zone_id: secondId }, { project_id: null }, { project_id: "another-project" },
      { name: "replacement.example.test." }, { type: "TXT" }, { version: 2 },
      { action: "NONE" }, { status: "ERROR" },
    ]) {
      expect(transform({ ...accepted, ...changes }, 202)).toBeNull();
    }
  });

  const receipt = { zoneId: firstId, zoneAccess: "owned", recordsetId: recordId, version: 3 };
  it.each([
    ["create", 3, "PENDING", "CREATE", "pending"],
    ["create", 3, "ACTIVE", "NONE", "succeeded"],
    ["create", 3, "ERROR", "CREATE", "failed"],
    ["create", 3, "ERROR", "UPDATE", "pending"],
    ["update", 2, "ACTIVE", "NONE", "pending"],
    ["update", 3, "PENDING", "UPDATE", "pending"],
    ["update", 3, "ACTIVE", "UPDATE", "pending"],
    ["update", 3, "ACTIVE", "NONE", "succeeded"],
    ["update", 3, "ERROR", "UPDATE", "failed"],
  ] as const)("reads %s at version %i, %s/%s as %s", async (operation, version, status, action, data) => {
    mocks.openstackRequest.mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ ...ownedRecord, version, status, action, records: ["private-record-value"] });
    const result = await getDesignateRecordsetStatus(scope, { ...receipt, operation });
    expect(result).toMatchObject({ ok: true, data, scope });
    expect(JSON.stringify(result)).not.toContain("private-record-value");
  });

  it.each([
    { version: 4 }, { zone_id: secondId }, { id: secondId }, { project_id: null },
    { project_id: "other-project" }, { status: "ERROR", action: "DELETE" },
  ])("cannot settle a different or deleted recordset change (%j)", async (changes) => {
    mocks.openstackRequest.mockResolvedValueOnce(zone).mockResolvedValueOnce({ ...ownedRecord, ...changes });
    await expect(getDesignateRecordsetStatus(scope, { ...receipt, operation: "update" })).resolves.toMatchObject({
      ok: false, error: { code: "not-found", retryable: false },
    });
  });

  it("does not mistake a missing record after acceptance for success or failure", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(zone)
      .mockRejectedValueOnce(new OpenStackRequestError(404, "private backend detail"));
    const result = await getDesignateRecordsetStatus(scope, { ...receipt, operation: "create" });
    expect(result).toMatchObject({ ok: false, error: { retryable: true } });
    expect(JSON.stringify(result)).not.toContain("private backend detail");
  });

  it.each([
    [
      "SRV",
      "_sip._tcp",
      "10  5 5060 sip.example.org",
      "10 5 5060 sip.example.org.",
    ],
    ["CAA", "@", '0 issue "letsencrypt.org"', "0 issue letsencrypt.org"],
    ["NS", "child", "ns1.example.org", "ns1.example.org."],
    [
      "HTTPS",
      "@",
      '1 edge.example.org. alpn="h2,h3" port="443"',
      "1 edge.example.org. alpn=h2,h3 port=443",
    ],
    [
      "SVCB",
      "_dns",
      '1 resolver.example.org. alpn="h2" dohpath="/dns-query{?dns}"',
      "1 resolver.example.org. alpn=h2 dohpath=/dns-query{?dns}",
    ],
  ])(
    "creates a %s recordset with Designate's value format",
    async (type, name, input, expected) => {
      mocks.openstackRequest.mockResolvedValueOnce(zone);
      await mutateDesignateRecordset(scope, firstId, {
        operation: "create",
        fields: { name, type, records: [input] },
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "POST",
          path: `/v2/zones/${firstId}/recordsets`,
          body: {
            name: name === "@" ? zone.name : `${name}.${zone.name}`,
            type,
            records: [expected],
          },
        }),
      );
    },
  );

  it("creates a PTR recordset with the reverse owner and absolute targets", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(reverseZone);
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "create",
        fields: {
          name: "192.0.2.42",
          type: "PTR",
          records: ["host.example.org", "backup.example.org."],
        },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: `/v2/zones/${firstId}/recordsets`,
        body: {
          name: ptrRecord.name,
          type: "PTR",
          records: ["host.example.org.", "backup.example.org."],
        },
      }),
    );
  });

  it("does not submit a PTR address outside the selected reverse zone", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(reverseZone);
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "create",
        fields: {
          name: "192.0.3.42",
          type: "PTR",
          records: ["host.example.org."],
        },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("edits an owned PTR but cannot delete an explicitly managed PTR", async () => {
    const target = { recordsetId: recordId, version: 3 };
    mocks.openstackRequest
      .mockResolvedValueOnce(reverseZone)
      .mockResolvedValueOnce(ptrRecord)
      .mockResolvedValueOnce(reverseZone)
      .mockResolvedValueOnce({ ...ptrRecord, managed: true });
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "update",
        ...target,
        fields: { records: ["replacement.example.org"] },
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "delete",
        ...target,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path: `/v2/zones/${firstId}/recordsets/${recordId}`,
        body: { records: ["replacement.example.org."] },
      }),
    );
  });

  it("deletes only the selected owned PTR without a managed override", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(reverseZone)
      .mockResolvedValueOnce(ptrRecord);
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "delete",
        recordsetId: recordId,
        version: 3,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/v2/zones/${firstId}/recordsets/${recordId}`,
        body: undefined,
      }),
    );
  });

  it.each([
    { ...createRecord.fields, name: "outside.test." },
    { ...createRecord.fields, records: ["2001:db8::1"] },
    {
      ...createRecord.fields,
      name: "@",
      type: "CNAME",
      records: ["www.example.org."],
    },
    { ...createRecord.fields, type: "SOA" },
    { ...createRecord.fields, type: "LOC" },
    { ...createRecord.fields, type: "SPF", records: ['"v=spf1 -all"'] },
    {
      ...createRecord.fields,
      type: "CAA",
      records: ["0 iodef ftp://example.org/report"],
    },
    {
      ...createRecord.fields,
      type: "SRV",
      records: ["10 5 5060 sip.example.org."],
    },
  ])("does not submit invalid create fields to Designate", async (fields) => {
    mocks.openstackRequest.mockResolvedValueOnce(zone);
    await expect(
      mutateDesignateRecordset(scope, firstId, { operation: "create", fields }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...zone, project_id: "another-project" }, "not-found"],
    [{ ...zone, type: "SECONDARY" }, "validation-failed"],
    [{ ...zone, status: "PENDING" }, "conflict"],
  ] as const)(
    "does not write to an inaccessible or non-writable zone",
    async (parent, code) => {
      mocks.openstackRequest.mockResolvedValueOnce(parent);
      await expect(
        mutateDesignateRecordset(scope, firstId, createRecord),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ ...ownedRecord, project_id: "another-project" }, "not-found"],
    [{ ...ownedRecord, project_id: undefined }, "not-found"],
    [{ ...ownedRecord, zone_id: secondId }, "not-found"],
    [{ ...ownedRecord, id: secondId }, "not-found"],
    [{ ...ownedRecord, type: "SOA" }, "validation-failed"],
    [
      { ...ownedRecord, type: "NS", name: zone.name.toUpperCase() },
      "validation-failed",
    ],
    [{ ...ownedRecord, managed: true }, "validation-failed"],
    [{ ...ownedRecord, version: 4 }, "conflict"],
    [{ ...ownedRecord, status: "PENDING" }, "conflict"],
  ] as const)(
    "does not delete a mismatched, managed, or stale recordset",
    async (record, code) => {
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(record);
      await expect(
        mutateDesignateRecordset(scope, firstId, {
          operation: "delete",
          recordsetId: recordId,
          version: 3,
        }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each(["@", "EXAMPLE.TEST.", "*"])(
    "rejects NS creation at %s",
    async (name) => {
      mocks.openstackRequest.mockResolvedValueOnce(zone);
      await expect(
        mutateDesignateRecordset(scope, firstId, {
          operation: "create",
          fields: { name, type: "NS", records: ["ns1.example.org."] },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      {
        operation: "update",
        recordsetId: recordId,
        fields: { records: ["ns2.example.org"] },
      },
      "PUT",
    ],
    [{ operation: "delete", recordsetId: recordId }, "DELETE"],
  ] as const)(
    "allows %s on an owned child NS but never on the apex",
    async (mutation, method) => {
      const delegation = {
        ...standardRecordset,
        type: "NS",
        records: ["ns1.example.org."],
      };
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce({ ...delegation, name: zone.name });
      await expect(
        mutateDesignateRecordset(scope, firstId, mutation),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();

      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce({ ...delegation, name: `child.${zone.name}` });
      await expect(
        mutateDesignateRecordset(scope, firstId, mutation),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method,
          ...(method === "PUT" && { body: { records: ["ns2.example.org."] } }),
        }),
      );
    },
  );

  it("updates only submitted values and resets TTL using null", async () => {
    const path = `/v2/zones/${firstId}/recordsets/${recordId}`;
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce(ownedRecord);
    await mutateDesignateRecordset(scope, firstId, {
      operation: "update",
      recordsetId: recordId,
      version: 3,
      fields: { ttl: null, records: ["10 replacement.example.org"] },
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path }),
    );
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        path,
        body: { ttl: null, records: ["10 replacement.example.org."] },
        invalidates: [`/dns/zones/${firstId}`],
      }),
    );
  });

  it("normalizes edits according to the stored CAA type", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ ...standardRecordset, type: "CAA" });
    await mutateDesignateRecordset(scope, firstId, {
      operation: "update",
      recordsetId: recordId,
      version: 3,
      fields: {
        records: [
          '128 issuewild "letsencrypt.org;validationmethods=dns-01"',
          '0 iodef "mailto:dns@example.org"',
        ],
      },
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "PUT",
        body: {
          records: [
            "128 issuewild letsencrypt.org; validationmethods=dns-01",
            "0 iodef mailto:dns@example.org",
          ],
        },
      }),
    );
  });

  it("rejects a malformed CAA edit before writing any record values", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce({ ...standardRecordset, type: "CAA" });
    await expect(
      mutateDesignateRecordset(scope, firstId, {
        operation: "update",
        recordsetId: recordId,
        version: 3,
        fields: {
          records: [
            "0 issue letsencrypt.org",
            "0 iodef ftp://example.org/report",
          ],
        },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it.each([
    [
      { operation: "update", fields: { ttl: 600 }, recordsetId: recordId },
      "PUT",
    ],
    [{ operation: "delete", recordsetId: recordId }, "DELETE"],
  ] as const)(
    "allows %s when the standard payload omits managed, without an override",
    async (input, method) => {
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(standardRecordset);
      await expect(
        mutateDesignateRecordset(scope, firstId, input),
      ).resolves.toMatchObject({ ok: true });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ method }),
      );
      expect(
        mocks.executeOpenStackMutation.mock.calls[0][0],
      ).not.toHaveProperty("headers");
    },
  );

  it.each([
    [
      { operation: "update", fields: { ttl: 600 }, recordsetId: recordId },
      400,
      "Managed records may not be updated",
      true,
    ],
    [
      { operation: "delete", recordsetId: recordId },
      400,
      "Managed records may not be deleted",
      true,
    ],
    [
      { operation: "update", fields: { ttl: 600 }, recordsetId: recordId },
      400,
      "TTL is below the cloud minimum",
      false,
    ],
    [
      { operation: "delete", recordsetId: recordId },
      403,
      "Managed records may not be deleted",
      false,
    ],
  ] as const)(
    "explains only the managed-record rejection (%s, %s, %s)",
    async (input, status, message, managed) => {
      mocks.openstackRequest
        .mockResolvedValueOnce(zone)
        .mockResolvedValueOnce(standardRecordset);
      const rejection = {
        ok: false,
        status: "error",
        error: {
          code: "validation-failed",
          status,
          message,
          requestId: "req-example",
          retryable: false,
        },
        scope,
      };
      mocks.executeOpenStackMutation.mockResolvedValueOnce(rejection);
      await expect(
        mutateDesignateRecordset(scope, firstId, input),
      ).resolves.toEqual({
        ...rejection,
        error: {
          ...rejection.error,
          message: managed
            ? "This recordset is managed by OpenStack and cannot be edited or deleted here."
            : message,
        },
      });
      expect(mocks.executeOpenStackMutation).toHaveBeenCalledOnce();
      expect(
        mocks.executeOpenStackMutation.mock.calls[0][0],
      ).not.toHaveProperty("headers");
    },
  );

  it("deletes only the selected recordset without managed overrides", async () => {
    const path = `/v2/zones/${firstId}/recordsets/${recordId}`;
    mocks.openstackRequest
      .mockResolvedValueOnce(zone)
      .mockResolvedValueOnce(ownedRecord);
    await mutateDesignateRecordset(scope, firstId, {
      operation: "delete",
      recordsetId: recordId,
    });
    const [request] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(request).toMatchObject({ method: "DELETE", path, body: undefined });
    expect(request).not.toHaveProperty("headers");
  });
});
