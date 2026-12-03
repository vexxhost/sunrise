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
  getIncomingDesignateZone,
  listDesignateRecordsets,
  listIncomingDesignateZoneRecordsets,
  listIncomingDesignateZones,
  mutateDesignateRecordset,
} from "./designate-server";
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

  it("returns the summary without private attributes on the recipient route", async () => {
    mockVerifiedZone();
    await expect(getIncomingDesignateZone(recipient, zoneId)).resolves.toEqual(
      zone,
    );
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
