import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";
import { OpenStackRequestError } from "./request";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
}));

vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.getSession,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));

import {
  listNovaAttachmentInstancePage,
  listProjectNovaServerPage,
} from "./nova-server-page-actions";

const region = "RegionOne";
const projectId = "11111111222243338444555555555555";
const otherProjectId = "44444444222243338444555555555555";
const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const server = (number: number, owner = projectId) => ({
  id: id(number),
  tenant_id: owner,
  status: "ACTIVE",
});
const link = (number: number) => ({
  href: `https://alternate.invalid/v2.1/servers/detail?marker=${id(number)}&all_tenants=1`,
  rel: "next",
});

describe("listProjectNovaServerPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv(
      "SUNRISE_SESSION_SECRET",
      "test-secret-for-compute-pages-0123456",
    );
    mocks.getSession.mockResolvedValue({ regionId: region, projectId });
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("requests one owned page at a time with a stable sort and keeps only the upstream marker", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({
        servers: [server(1, otherProjectId), server(2), server(2)],
        servers_links: [link(2)],
      })
      .mockResolvedValueOnce({ servers: [server(3)] });
    const first = await listProjectNovaServerPage(region, projectId);

    expect(first.servers).toEqual([server(2)]);
    expect(first.nextCursor).toMatch(new RegExp(`^${id(2)}\\.`));
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    await expect(
      listProjectNovaServerPage(
        region,
        "11111111-2222-4333-8444-555555555555",
        first.nextCursor!,
      ),
    ).resolves.toEqual({ servers: [server(3)], nextCursor: null });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith({
      regionId: region,
      serviceType: "compute",
      serviceName: "nova",
      path: `/servers/detail?limit=50&sort_key=created_at&sort_key=uuid&sort_dir=desc&sort_dir=desc&marker=${id(2)}`,
      apiVersion: "compute 2.79",
      errorMode: "throw",
    });
  });

  it("rejects a mismatched scope, a changed marker, and a cursor from another project or region", async () => {
    mocks.openstackRequest.mockResolvedValueOnce({
      servers: [server(1)],
      servers_links: [link(1)],
    });
    const { nextCursor } = await listProjectNovaServerPage(region, projectId);

    await expect(
      listProjectNovaServerPage(region, otherProjectId),
    ).rejects.toThrow("active project and region");
    await expect(
      listProjectNovaServerPage(
        region,
        projectId,
        nextCursor!.replace(id(1), id(2)),
      ),
    ).rejects.toThrow("Invalid Compute page cursor.");

    mocks.getSession.mockResolvedValue({
      regionId: region,
      projectId: otherProjectId,
    });
    await expect(
      listProjectNovaServerPage(region, otherProjectId, nextCursor!),
    ).rejects.toThrow("Invalid Compute page cursor.");
    mocks.getSession.mockResolvedValue({ regionId: "RegionTwo", projectId });
    await expect(
      listProjectNovaServerPage("RegionTwo", projectId, nextCursor!),
    ).rejects.toThrow("Invalid Compute page cursor.");
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["unrelated marker", [server(1)], [link(2)]],
    ["unowned marker", [server(1, otherProjectId)], [link(1)]],
    ["ambiguous next link", [server(1)], [link(1), link(1)]],
    [
      "ambiguous marker",
      [server(1)],
      [{ ...link(1), href: `${link(1).href}&marker=${id(1)}` }],
    ],
    [
      "wrong endpoint",
      [server(1)],
      [{ ...link(1), href: `/servers?marker=${id(1)}` }],
    ],
  ] as const)("rejects an upstream %s", async (_case, servers, links) => {
    mocks.openstackRequest.mockResolvedValueOnce({
      servers,
      servers_links: links,
    });
    await expect(listProjectNovaServerPage(region, projectId)).rejects.toThrow(
      "Invalid Compute server page link.",
    );
  });

  it("rejects a response that repeats the requested marker", async () => {
    const page = { servers: [server(1)], servers_links: [link(1)] };
    mocks.openstackRequest.mockResolvedValue(page);
    const { nextCursor } = await listProjectNovaServerPage(region, projectId);
    await expect(
      listProjectNovaServerPage(region, projectId, nextCursor!),
    ).rejects.toThrow("Invalid Compute server page link.");
  });

  it("reports picker page failures as retryable reads instead of route errors", async () => {
    mocks.openstackRequest
      .mockRejectedValueOnce(new Error("Service unavailable"))
      .mockResolvedValueOnce({ servers: [server(1)] });

    await expect(
      listNovaAttachmentInstancePage(region, projectId),
    ).resolves.toBeNull();
    await expect(
      listNovaAttachmentInstancePage(region, projectId),
    ).resolves.toEqual({
      servers: [server(1)],
      nextCursor: null,
    });
  });

  it("only sends bounded literal name filters and binds continuations to the name", async () => {
    const match = { ...server(1), name: "db[1].prod" };
    mocks.openstackRequest.mockResolvedValueOnce({
      servers: [match, { ...server(2), name: "db1.prod" }],
      servers_links: [link(2)],
    });
    const first = await listNovaAttachmentInstancePage(region, projectId, undefined, " db[1].prod ");
    expect(first?.servers).toEqual([match]);
    const cursor = first?.nextCursor;
    if (!cursor) throw new Error("Expected a filtered continuation.");
    const { path } = mocks.openstackRequest.mock.calls[0][0];
    const filters = new URL(path, "https://nova.invalid").searchParams;
    expect(filters.get("name")).toBe("^db\\[1\\]\\.prod$");
    expect(filters.get("limit")).toBe("50");
    for (const search of ["", "other", id(1)]) {
      await expect(listNovaAttachmentInstancePage(region, projectId, cursor, search)).resolves.toBeNull();
    }
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
    mocks.openstackRequest.mockResolvedValueOnce({ servers: [] });
    await expect(listNovaAttachmentInstancePage(region, projectId, cursor, match.name))
      .resolves.toEqual({ servers: [], nextCursor: null });
    expect(mocks.openstackRequest.mock.calls[1][0].path).toContain("&marker=" + id(2));
  });

  it("reads just the instance with the requested ID in the active scope", async () => {
    await expect(listNovaAttachmentInstancePage(region, otherProjectId, undefined, id(1))).resolves.toBeNull();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    mocks.openstackRequest.mockResolvedValueOnce({ server: server(1) });
    await expect(listNovaAttachmentInstancePage(region, projectId, undefined, id(1)))
      .resolves.toEqual({ servers: [server(1)], nextCursor: null });
    expect(mocks.openstackRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      regionId: region, path: "/servers/" + id(1), apiVersion: "compute 2.79",
    }));

    for (const unrelated of [server(1, otherProjectId), server(2)]) {
      mocks.openstackRequest.mockResolvedValueOnce({ server: unrelated });
      await expect(listNovaAttachmentInstancePage(region, projectId, undefined, id(1)))
        .resolves.toEqual({ servers: [], nextCursor: null });
    }
    for (const status of [403, 404, 503]) {
      mocks.openstackRequest.mockRejectedValueOnce(new OpenStackRequestError(status, ""));
      await expect(listNovaAttachmentInstancePage(region, projectId, undefined, id(1)))
        .resolves.toEqual(status === 503 ? null : { servers: [], nextCursor: null });
    }
  });
});
