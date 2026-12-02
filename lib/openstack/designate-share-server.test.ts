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
