import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServiceEndpoint: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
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

import {
  getDesignateZone,
  listDesignateRecordsets,
  listDesignateZoneNameservers,
  listDesignateZones,
} from "./designate-server";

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

describe("Designate project reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "scoped-token",
    });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.getServiceEndpoint.mockResolvedValue(endpoint);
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

  it("reads all pages, filters foreign zones, and never forwards pagination origins or extra parameters", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        zones: [{ ...zone, id: secondId, project_id: "another-project" }],
        links: {
          next: `https://elsewhere.test/prefix/v2/zones?marker=${secondId}&all_projects=true&limit=1`,
        },
      })
      .mockResolvedValueOnce({ zones: [zone], links: { next: null } });
    await expect(listDesignateZones(scope)).resolves.toEqual([zone]);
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

  it("preserves optional zone properties without adding them to the collection contract", async () => {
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
      { ...zone, type: "SECONDARY" },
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
});
