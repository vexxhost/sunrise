import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServiceCatalog: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/openstack/catalog", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/openstack/catalog")>();
  return {
    ...original,
    getServiceCatalog: mocks.getServiceCatalog,
  };
});

import type { OpenStackCatalogService } from "@/lib/openstack/catalog";
import { loadOperationalFeed } from "@/lib/openstack/operational-feed";

const catalog: OpenStackCatalogService[] = [
  {
    name: "nova",
    type: "compute",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://nova.example.test/v2.1",
      },
    ],
  },
  {
    name: "cinder",
    type: "volumev3",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://cinder.example.test/v3/project-id",
      },
    ],
  },
  {
    name: "glance",
    type: "image",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://glance.example.test",
      },
    ],
  },
  {
    name: "magnum",
    type: "container-infra",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://magnum.example.test/v1",
      },
    ],
  },
];

const now = Date.parse("2026-08-29T12:00:00Z");
const cinderMessageId = "c525a952-1291-4906-8c48-6d3d9d3e2f01";
const cinderMessagesUrl =
  "https://cinder.example.test/v3/project-id/messages?project_id=project-id&limit=20&sort=created_at%3Adesc";
const payloads: Record<string, unknown> = {
  "https://nova.example.test/v2.1/servers/detail?status=ERROR&project_id=project-id&limit=20":
    {
      servers: [
        {
          id: "server-id",
          name: "broken-server",
          tenant_id: "project-id",
          status: "ERROR",
          updated: "2026-08-29T11:40:00Z",
        },
        {
          id: "foreign-server",
          name: "not-ours",
          tenant_id: "another-project",
          status: "ERROR",
        },
      ],
    },
  [cinderMessagesUrl]: {
    messages: [
      {
        id: cinderMessageId,
        message_level: "ERROR",
        resource_type: "VOLUME",
        resource_uuid: "volume-id",
        user_message: "No storage could be allocated.",
        created_at: "2026-08-28T12:00:00Z",
      },
      {
        id: "c525a952-1291-4906-8c48-6d3d9d3e2f02",
        message_level: "ERROR",
        resource_type: "VOLUME",
        created_at: "2026-08-01T12:00:00Z",
      },
    ],
  },
  "https://glance.example.test/v2/images?status=killed&owner=project-id&limit=20&sort=updated_at%3Adesc":
    {
      images: [
        {
          id: "image-id",
          name: "broken-image",
          owner: "project-id",
          status: "killed",
          updated_at: "2026-08-29T11:30:00Z",
        },
        {
          id: "foreign-image",
          owner: "another-project",
          status: "killed",
        },
      ],
    },
  "https://magnum.example.test/v1/clusters/detail?limit=20&sort_key=uuid&sort_dir=asc":
    {
      clusters: [
        {
          uuid: "failed-cluster",
          name: "failed-k8s",
          project_id: "project-id",
          status: "CREATE_FAILED",
          status_reason: "Stack creation failed.",
          updated_at: "2026-08-29T11:00:00Z",
        },
        {
          uuid: "unhealthy-cluster",
          name: "unhealthy-k8s",
          project_id: "project-id",
          status: "UPDATE_COMPLETE",
          health_status: "UNHEALTHY",
          health_status_reason: {
            "control-plane-a.Ready": "True",
            "worker-b.Ready": "False",
            api: "ok",
          },
          updated_at: "2026-08-29T10:00:00Z",
        },
        {
          uuid: "foreign-cluster",
          name: "not-ours",
          project_id: "another-project",
          status: "CREATE_FAILED",
        },
      ],
    },
};

describe("operational feed loading", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.getServiceCatalog.mockReset();
    mocks.redirect.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("loads bounded, active-project operational signals from each service", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (!(url in payloads)) throw new Error(`Unexpected URL: ${url}`);
        // Older versions route even the documented messages path to 404.
        if (
          url.includes("/messages?") &&
          new Headers(init?.headers).get("OpenStack-API-Version") !==
            "volume 3.5"
        ) {
          return new Response(null, { status: 404 });
        }
        return Response.json(payloads[url]);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadOperationalFeed({
      token: "project-token",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });

    expect(result.sources).toEqual([
      expect.objectContaining({ id: "compute", status: "available" }),
      expect.objectContaining({ id: "block-storage", status: "available" }),
      expect.objectContaining({ id: "images", status: "available" }),
      expect.objectContaining({ id: "kubernetes", status: "available" }),
    ]);
    expect(result.signals.map((signal) => signal.id)).toEqual([
      "compute:server-id",
      `block-storage:${cinderMessageId}`,
      "image:image-id",
      "kubernetes:failed-cluster",
      "kubernetes:unhealthy-cluster",
    ]);
    expect(
      result.signals.find(
        ({ id }) => id === `block-storage:${cinderMessageId}`,
      ),
    ).toMatchObject({
      detail: "No storage could be allocated.",
      href: `/compute/volumes/messages?id=${cinderMessageId}`,
    });
    expect(result.signals).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: expect.stringContaining("foreign") }),
      ]),
    );
    expect(mocks.getServiceCatalog).not.toHaveBeenCalled();
  });

  it("uses the active project rather than trusting the Cinder catalog path to scope messages", async () => {
    const fetchMock = vi.fn(async () => Response.json({ messages: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await loadOperationalFeed({
      token: "admin-in-active-project",
      regionId: "RegionOne",
      projectId: "project-b",
      catalog: catalog.filter(({ type }) => type === "volumev3"),
      now,
    });

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://cinder.example.test/v3/project-id/messages?project_id=project-b&limit=20&sort=created_at%3Adesc",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(
      result.sources.find(({ id }) => id === "block-storage")?.status,
    ).toBe("available");
  });

  it("does not display any Cinder messages from a mismatched project response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        Response.json(
          String(input) === cinderMessagesUrl
            ? {
                messages: [
                  {
                    id: cinderMessageId,
                    project_id: "another-project",
                    message_level: "ERROR",
                    user_message: "Foreign failure",
                    created_at: "2026-08-29T11:00:00Z",
                  },
                ],
              }
            : payloads[String(input)],
        ),
      ),
    );
    const result = await loadOperationalFeed({
      token: "admin-in-active-project",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });
    expect(
      result.signals.some(({ id }) => id.startsWith("block-storage:")),
    ).toBe(false);
    expect(
      result.sources.find(({ id }) => id === "block-storage")?.status,
    ).toBe("error");
  });

  it.each([
    ["VOLUME_SNAPSHOT", "Volume snapshot operation failed"],
    ["VOLUME_BACKUP", "Volume backup operation failed"],
  ])(
    "labels Cinder %s failures from the service's resource type",
    async (type, title) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({
            messages: [
              {
                id: cinderMessageId,
                resource_type: type,
                message_level: "ERROR",
                created_at: "2026-08-29T11:00:00Z",
              },
            ],
          }),
        ),
      );
      const result = await loadOperationalFeed({
        token: "project-token",
        regionId: "RegionOne",
        projectId: "project-id",
        catalog: catalog.filter(({ type }) => type === "volumev3"),
        now,
      });
      expect(result.signals).toEqual([
        expect.objectContaining({
          title,
          href: `/compute/volumes/messages?id=${cinderMessageId}`,
        }),
      ]);
    },
  );

  it("does not bypass a deployed Block Storage microversion cap", async () => {
    vi.stubEnv("SUNRISE_API_MICROVERSION_VOLUME", "3.4");
    const fetchMock = vi.fn(async (input: string | URL | Request) =>
      Response.json(payloads[String(input)]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await loadOperationalFeed({
      token: "project-token",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/messages?"),
      ),
    ).toBe(false);
    expect(
      result.sources.find(({ id }) => id === "block-storage"),
    ).toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("exceeds the configured maximum 3.4"),
    });
    expect(result.sources.find(({ id }) => id === "compute")?.status).toBe(
      "available",
    );
  });

  it.each([
    [404, "Cinder operation messages endpoint unavailable"],
    [406, "Cinder operation messages require API microversion 3.5"],
    [403, "Resource health requires permission"],
  ])(
    "labels Cinder HTTP %i according to the response",
    async (status, message) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          return url.includes("/messages?")
            ? new Response(null, { status })
            : Response.json(payloads[url]);
        }),
      );
      const result = await loadOperationalFeed({
        token: "project-token",
        regionId: "RegionOne",
        projectId: "project-id",
        catalog,
        now,
      });
      expect(
        result.sources.find(({ id }) => id === "block-storage"),
      ).toMatchObject({
        status: status === 403 ? "forbidden" : "unavailable",
        message,
      });
    },
  );

  it("reports per-source coverage failures without discarding healthy sources", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("nova.example.test")) {
          return new Response(null, { status: 403, statusText: "Forbidden" });
        }
        if (url.includes("glance.example.test")) {
          return new Response(null, { status: 404, statusText: "Not Found" });
        }
        if (url.includes("magnum.example.test")) {
          return Response.json({ clusters: [] });
        }
        return Response.json({ messages: [] });
      }),
    );

    const result = await loadOperationalFeed({
      token: "project-token",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });

    expect(result.sources.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: "compute", status: "forbidden" },
      { id: "block-storage", status: "available" },
      { id: "images", status: "unavailable" },
      { id: "kubernetes", status: "available" },
    ]);
  });

  it("filters detailed Magnum clusters to the active project", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (
          url ===
          "https://magnum.example.test/v1/clusters/detail?limit=20&sort_key=uuid&sort_dir=asc"
        ) {
          return Response.json({
            clusters: [
              {
                uuid: "ours",
                name: "ours",
                project_id: "project-id",
                status: "CREATE_COMPLETE",
                health_status: "UNHEALTHY",
                health_status_reason: { "worker-a.Ready": "False" },
              },
              {
                uuid: "foreign",
                name: "foreign",
                project_id: "another-project",
                status: "CREATE_FAILED",
              },
            ],
          });
        }
        if (url.includes("nova.example.test")) {
          return Response.json({ servers: [] });
        }
        if (url.includes("glance.example.test")) {
          return Response.json({ images: [] });
        }
        return Response.json({ messages: [] });
      }),
    );

    const result = await loadOperationalFeed({
      token: "project-token",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });

    expect(
      result.sources.find((source) => source.id === "kubernetes"),
    ).toMatchObject({ status: "available" });
    expect(result.signals).toEqual([
      expect.objectContaining({
        id: "kubernetes:ours",
        detail: "worker-a is not ready.",
      }),
    ]);
  });

  it("paginates Magnum clusters before declaring the health check complete", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      uuid: `cluster-${String(index + 1).padStart(2, "0")}`,
      project_id: "project-id",
      status: "CREATE_COMPLETE",
      health_status: "HEALTHY",
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("nova.example.test")) {
        return Response.json({ servers: [] });
      }
      if (url.includes("cinder.example.test")) {
        return Response.json({ messages: [] });
      }
      if (url.includes("glance.example.test")) {
        return Response.json({ images: [] });
      }
      if (
        url ===
        "https://magnum.example.test/v1/clusters/detail?limit=20&sort_key=uuid&sort_dir=asc"
      ) {
        return Response.json({ clusters: firstPage });
      }
      if (
        url ===
        "https://magnum.example.test/v1/clusters/detail?limit=20&sort_key=uuid&sort_dir=asc&marker=cluster-20"
      ) {
        return Response.json({
          clusters: [
            {
              uuid: "cluster-21",
              name: "last-cluster",
              project_id: "project-id",
              status: "UPDATE_FAILED",
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadOperationalFeed({
      token: "project-token",
      regionId: "RegionOne",
      projectId: "project-id",
      catalog,
      now,
    });

    expect(
      result.sources.find((source) => source.id === "kubernetes"),
    ).toMatchObject({ status: "available" });
    expect(result.signals).toEqual([
      expect.objectContaining({ id: "kubernetes:cluster-21" }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://magnum.example.test/v1/clusters/detail?limit=20&sort_key=uuid&sort_dir=asc&marker=cluster-20",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("redirects when the Magnum detail collection reports an expired token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("nova.example.test")) {
          return Response.json({ servers: [] });
        }
        if (url.includes("cinder.example.test")) {
          return Response.json({ messages: [] });
        }
        if (url.includes("glance.example.test")) {
          return Response.json({ images: [] });
        }
        if (url.includes("/clusters/detail")) {
          return new Response(null, {
            status: 401,
            statusText: "Unauthorized",
          });
        }
        return Response.json({ clusters: [] });
      }),
    );

    await expect(
      loadOperationalFeed({
        token: "project-token",
        regionId: "RegionOne",
        projectId: "project-id",
        catalog,
        now,
      }),
    ).rejects.toThrow("redirect:/auth/refresh");
    expect(mocks.redirect).toHaveBeenCalledWith("/auth/refresh");
  });

  it("redirects when a resource check reports an expired token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, { status: 401, statusText: "Unauthorized" }),
      ),
    );

    await expect(
      loadOperationalFeed({
        token: "expired-token",
        regionId: "RegionOne",
        projectId: "project-id",
        catalog,
        now,
      }),
    ).rejects.toThrow("redirect:/auth/refresh");
    expect(mocks.redirect).toHaveBeenCalledWith("/auth/refresh");
  });
});
