import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  manilaDetailApiVersion: vi.fn(),
  manilaRecycleBinSupport: vi.fn(),
  manilaShareLocksSupport: vi.fn(),
  openstackRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/openstack/capabilities-server", () => ({
  manilaDetailApiVersion: mocks.manilaDetailApiVersion,
  manilaRecycleBinSupport: mocks.manilaRecycleBinSupport,
  manilaShareLocksSupport: mocks.manilaShareLocksSupport,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import {
  assertShareNetworkPlacement,
  getSecurityService,
  getShare,
  getShareDeletionLock,
  getShareNetwork,
  getShareNetworkSubnet,
  getShareSnapshot,
  getUserMessage,
  listRecycledShares,
  listShareDeletionLocks,
  listShareAccessRules,
  listSecurityServices,
  listShareNetworkSecurityServices,
  listShareNetworkSubnets,
  listShares,
  listUserMessages,
} from "@/lib/openstack/manila-server";
import { OpenStackRequestError } from "@/lib/openstack/request";

describe("Manila project scoping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      projectId: "project-a",
      regionId: "RegionOne",
    });
    mocks.manilaDetailApiVersion.mockResolvedValue("2.51");
    mocks.manilaRecycleBinSupport.mockResolvedValue({
      status: "supported",
      requestedMicroversion: "2.69",
    });
    mocks.manilaShareLocksSupport.mockResolvedValue({
      status: "supported",
      requestedMicroversion: "2.81",
    });
  });

  const projectLock = {
    id: "lock-a",
    project_id: "project-a",
    resource_id: "share-a",
    resource_type: "share",
    resource_action: "delete",
    lock_context: "user",
  };

  it("uses the real page size and filters out foreign, non-share and non-delete locks", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        resource_locks: [
          projectLock,
          { ...projectLock, id: "foreign", project_id: "project-b" },
          { ...projectLock, id: "access", resource_type: "access_rule" },
        ],
        count: 5,
      })
      .mockResolvedValueOnce({
        resource_locks: [
          { ...projectLock, id: "other-action", resource_action: "show" },
          { ...projectLock, id: "lock-b" },
        ],
        count: 5,
      });

    await expect(listShareDeletionLocks()).resolves.toEqual([
      projectLock,
      { ...projectLock, id: "lock-b" },
    ]);
    const requests = mocks.openstackRequest.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(2);
    for (const [index, request] of requests.entries()) {
      expect(request).toMatchObject({
        apiVersion: "2.81",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
      });
      const url = new URL(request.path, "https://manila.test");
      expect(url.pathname).toBe("/project-a/resource-locks");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        project_id: "project-a",
        resource_type: "share",
        resource_action: "delete",
        offset: index === 0 ? "0" : "3",
      });
      expect(url.searchParams.has("all_projects")).toBe(false);
    }
  });

  it.each([
    { resource_id: "share-b" },
    { project_id: "project-b" },
    { resource_type: "access_rule" },
    { resource_action: "show" },
  ])("rejects a lock that does not match the project and share (%j)", async (override) => {
    mocks.openstackRequest.mockResolvedValueOnce({
      resource_lock: { ...projectLock, ...override },
    });
    await expect(getShareDeletionLock("share-a", "lock-a", "2.81")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("requests only recycled shares and retains only verified project-owned entries", async () => {
    mocks.openstackRequest.mockResolvedValue({
      shares: [
        { id: "owned", project_id: "project-a", is_soft_deleted: true },
        { id: "unowned", is_soft_deleted: true },
        { id: "foreign", project_id: "project-b", is_soft_deleted: true },
        { id: "active", project_id: "project-a", is_soft_deleted: false },
        { id: "unverified", project_id: "project-a" },
      ],
    });

    await expect(listRecycledShares()).resolves.toEqual([
      expect.objectContaining({ id: "owned" }),
    ]);
    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/project-a/shares/detail?all_tenants=0&is_soft_deleted=true",
        apiVersion: "2.69",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
      }),
    );
  });

  it("does not fall back to an active-share listing when the recycle bin is unsupported", async () => {
    mocks.manilaRecycleBinSupport.mockResolvedValueOnce({
      status: "unsupported",
      message: "The share recycle bin requires API microversion 2.69.",
    });
    await expect(listRecycledShares()).rejects.toThrow("2.69");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("only exposes recycled shares to the explicit detail read", async () => {
    mocks.manilaDetailApiVersion.mockResolvedValue("2.70");
    mocks.openstackRequest.mockResolvedValue({
      share: { id: "share-a", project_id: "project-a", is_soft_deleted: true },
    });

    await expect(getShare("share-a")).rejects.toMatchObject({ status: 409 });
    await expect(getShare("share-a", { includeRecycled: true })).resolves.toMatchObject({
      id: "share-a",
      is_soft_deleted: true,
    });
    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "2.70" }),
    );
  });

  it("filters list responses to the active project", async () => {
    mocks.openstackRequest.mockResolvedValue({
      shares: [
        {
          id: "owned",
          size: 1,
          status: "available",
          share_proto: "NFS",
          project_id: "project-a",
        },
        {
          id: "other",
          size: 1,
          status: "available",
          share_proto: "NFS",
          project_id: "project-b",
        },
      ],
    });

    await expect(listShares()).resolves.toEqual([
      expect.objectContaining({ id: "owned" }),
    ]);
    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "2.51",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
        path: "/project-a/shares/detail?all_tenants=0",
      }),
    );
  });

  it("lists project user messages newest first with the baseline microversion", async () => {
    mocks.openstackRequest.mockResolvedValue({
      messages: [
        {
          id: "message-owned",
          action_id: "002",
          detail_id: "004",
          message_level: "ERROR",
          project_id: "project-a",
          request_id: "req-owned",
          resource_id: "share-a",
          resource_type: "SHARE",
          user_message: "create: Share server allocation failed.",
        },
        {
          id: "message-other",
          action_id: "002",
          detail_id: "004",
          message_level: "ERROR",
          project_id: "project-b",
          request_id: "req-other",
          resource_id: "share-b",
          resource_type: "SHARE",
          user_message: "create: Another project failure.",
        },
      ],
    });

    await expect(listUserMessages()).resolves.toEqual([
      expect.objectContaining({ id: "message-owned" }),
    ]);
    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "2.51",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
        path: "/project-a/messages?sort_key=created_at&sort_dir=desc",
      }),
    );
  });

  it("treats a cross-project user message as missing", async () => {
    mocks.openstackRequest.mockResolvedValue({
      message: {
        id: "message-a",
        action_id: "002",
        detail_id: "004",
        message_level: "ERROR",
        project_id: "project-b",
        request_id: "req-a",
        resource_id: "share-a",
        resource_type: "SHARE",
        user_message: "create: Share server allocation failed.",
      },
    });

    await expect(getUserMessage("message-a")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError && error.status === 404,
    );
  });

  it("uses the requested Manila microversion for share-network detail reads", async () => {
    mocks.openstackRequest.mockResolvedValue({
      share_network: {
        id: "share-network-a",
        project_id: "project-a",
      },
    });

    await getShareNetwork("share-network-a", "2.70");

    expect(mocks.openstackRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        apiVersion: "2.70",
        apiVersionHeader: "X-OpenStack-Manila-API-Version",
      }),
    );
  });

  it.each([
    ["share", getShare, { share: { id: "resource", project_id: "other" } }],
    [
      "share network",
      getShareNetwork,
      { share_network: { id: "resource", project_id: "other" } },
    ],
    [
      "share snapshot",
      getShareSnapshot,
      {
        snapshot: {
          id: "resource",
          share_id: "share-a",
          size: 1,
          status: "available",
          project_id: "other",
        },
      },
    ],
  ])("treats a cross-project %s as missing", async (_label, read, payload) => {
    mocks.openstackRequest.mockResolvedValue(payload);

    await expect(read("resource")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError && error.status === 404,
    );
  });

  it("accepts equivalent dashed and undashed project IDs", async () => {
    mocks.getSession.mockResolvedValue({
      projectId: "7a96a68d-c826-4f3d-84fa-fd95a72265c5",
      regionId: "RegionOne",
    });
    mocks.openstackRequest.mockResolvedValue({
      share: {
        id: "share-a",
        size: 1,
        status: "available",
        share_proto: "NFS",
        project_id: "7a96a68dc8264f3d84fafd95a72265c5",
      },
    });

    await expect(getShare("share-a")).resolves.toMatchObject({ id: "share-a" });
  });

  it("does not list child resources for a cross-project share", async () => {
    mocks.openstackRequest.mockResolvedValue({
      share: {
        id: "share-a",
        size: 1,
        status: "available",
        share_proto: "NFS",
        project_id: "project-b",
      },
    });

    await expect(listShareAccessRules("share-a")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError && error.status === 404,
    );
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it("accepts a matching project Neutron network and subnet", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) =>
      path.includes("/networks/")
        ? {
            network: {
              id: "network-a",
              project_id: "project-a",
              tenant_id: "project-a",
            },
          }
        : {
            subnet: {
              id: "subnet-a",
              network_id: "network-a",
              project_id: "project-a",
              tenant_id: "project-a",
            },
          },
    );

    await expect(
      assertShareNetworkPlacement("network-a", "subnet-a"),
    ).resolves.toBeUndefined();
  });

  it("rejects a Neutron subnet from another network", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) =>
      path.includes("/networks/")
        ? {
            network: {
              id: "network-a",
              project_id: "project-a",
              tenant_id: "project-a",
            },
          }
        : {
            subnet: {
              id: "subnet-b",
              network_id: "network-b",
              project_id: "project-a",
              tenant_id: "project-a",
            },
          },
    );

    await expect(
      assertShareNetworkPlacement("network-a", "subnet-b"),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError && error.status === 400,
    );
  });

  it("lists child subnets only after reading the project-owned parent", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) =>
      path.endsWith("/share-networks/share-network-a")
        ? {
            share_network: {
              id: "share-network-a",
              project_id: "project-a",
            },
          }
        : {
            share_network_subnets: [
              {
                id: "subnet-a",
                share_network_id: "share-network-a",
              },
              { id: "subnet-b", share_network_id: "other-network" },
            ],
          },
    );

    await expect(listShareNetworkSubnets("share-network-a")).resolves.toEqual([
      expect.objectContaining({ id: "subnet-a" }),
    ]);
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "/project-a/share-networks/share-network-a/subnets",
      }),
    );
  });

  it("rejects a subnet returned for another share network", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) =>
      path.endsWith("/share-networks/share-network-a")
        ? {
            share_network: {
              id: "share-network-a",
              project_id: "project-a",
            },
          }
        : {
            share_network_subnet: {
              id: "subnet-a",
              share_network_id: "other-network",
            },
          },
    );

    await expect(
      getShareNetworkSubnet("share-network-a", "subnet-a"),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof OpenStackRequestError && error.status === 404,
    );
  });

  it("filters security services to the active project and redacts passwords", async () => {
    mocks.openstackRequest.mockResolvedValue({
      security_services: [
        {
          id: "owned",
          name: "owned-directory",
          type: "ldap",
          project_id: "project-a",
          password: "must-not-cross-the-server-boundary",
        },
        {
          id: "other",
          name: "other-directory",
          type: "ldap",
          project_id: "project-b",
          password: "other-secret",
        },
      ],
    });

    const services = await listSecurityServices();

    expect(services).toEqual([
      expect.objectContaining({ id: "owned", name: "owned-directory" }),
    ]);
    expect(services[0]).not.toHaveProperty("password");
  });

  it("redacts a security-service password from detail responses", async () => {
    mocks.openstackRequest.mockResolvedValue({
      security_service: {
        id: "service-a",
        type: "kerberos",
        project_id: "project-a",
        password: "secret",
      },
    });

    const service = await getSecurityService("service-a");

    expect(service).toMatchObject({ id: "service-a", type: "kerberos" });
    expect(service).not.toHaveProperty("password");
  });

  it("derives share-network attachments from project security services", async () => {
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      if (path.endsWith("/share-networks/share-network-a")) {
        return {
          share_network: {
            id: "share-network-a",
            project_id: "project-a",
          },
        };
      }
      return {
        security_services: [
          {
            id: "attached",
            type: "ldap",
            project_id: "project-a",
            share_networks: ["share-network-a"],
          },
          {
            id: "unattached",
            type: "kerberos",
            project_id: "project-a",
            share_networks: [],
          },
        ],
      };
    });

    await expect(
      listShareNetworkSecurityServices("share-network-a"),
    ).resolves.toEqual([
      expect.objectContaining({
        id: "attached",
        share_networks: [{ id: "share-network-a" }],
      }),
    ]);
  });
});
