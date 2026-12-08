import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: vi.fn() }));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: vi.fn(),
}));

import { guardMutationContext } from "@/lib/mutation-context";
import { listNovaNetworkCatalog } from "./nova-network-catalog-actions";
import { openstackRequest } from "./request-server";

const guard = vi.mocked(guardMutationContext);
const read = vi.mocked(openstackRequest);
const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const port = (n: number, project_id = scope.projectId) => ({
  id: id(n),
  project_id,
});
const next = (n: number, collection = "ports") => ({
  rel: "next",
  href: `https://internal.example.test/proxy/v2.0/${collection}?marker=${id(n)}&limit=2&project_id=another-project&page_reverse=True`,
});

describe("Nova Neutron catalog reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    guard.mockResolvedValue({ ok: true, context: { scope } });
  });

  it("reads every page and does not inherit endpoint, query, or project from Neutron's link", async () => {
    read
      .mockResolvedValueOnce({
        ports: [port(1), port(2, "foreign-project")],
        ports_links: [next(2)],
      })
      .mockResolvedValueOnce({
        ports: [port(1), port(3)],
        ports_links: [next(3)],
      })
      .mockResolvedValueOnce({
        ports: [port(4)],
        ports_links: [{ rel: "previous", href: "?marker=ignored" }],
      });

    await expect(listNovaNetworkCatalog(scope, "ports")).resolves.toEqual([
      port(1),
      port(3),
      port(4),
    ]);
    const params = {
      regionId: "RegionOne",
      serviceType: "network",
      serviceName: "neutron",
      errorMode: "throw",
    };
    const path = "/v2.0/ports?limit=200&project_id=project-a";
    expect(read).toHaveBeenNthCalledWith(1, { ...params, path });
    expect(read).toHaveBeenNthCalledWith(2, {
      ...params,
      path: `${path}&marker=${id(2)}`,
    });
    expect(read).toHaveBeenNthCalledWith(3, {
      ...params,
      path: `${path}&marker=${id(3)}`,
    });
  });

  it("includes existing visible shared network names", async () => {
    const network = {
      id: id(1),
      name: "shared",
      project_id: "owner",
      shared: true,
    };
    read
      .mockResolvedValueOnce({
        networks: [network],
        networks_links: [next(1, "networks")],
      })
      .mockResolvedValueOnce({ networks: [port(2)] });
    await expect(listNovaNetworkCatalog(scope, "networks")).resolves.toEqual([
      network,
      port(2),
    ]);
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: `/v2.0/networks?limit=200&marker=${id(1)}`,
      }),
    );
  });

  it("uses Neutron's security_groups payload and accepts the legacy tenant owner field", async () => {
    const group = { id: id(1), tenant_id: scope.projectId };
    read.mockResolvedValue({
      security_groups: [group, port(2, "foreign-project")],
    });
    await expect(
      listNovaNetworkCatalog(scope, "security-groups"),
    ).resolves.toEqual([group]);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v2.0/security-groups?limit=200&project_id=project-a",
      }),
    );
  });

  it("accepts an empty unpaginated catalog but rejects failed or partial reads", async () => {
    read
      .mockResolvedValueOnce({ ports: [] })
      .mockResolvedValueOnce({ ports: [port(1)], ports_links: [next(1)] })
      .mockRejectedValueOnce(new Error("Neutron unavailable"))
      .mockResolvedValueOnce(null);
    await expect(listNovaNetworkCatalog(scope, "ports")).resolves.toEqual([]);
    await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow(
      "Neutron unavailable",
    );
    await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow();
  });

  it.each([[next(2)], [next(1, "networks")], [next(1), next(1)]])(
    "rejects a continuation that does not match the page",
    async (...links) => {
      read.mockResolvedValue({ ports: [port(1)], ports_links: links });
      await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow(
        "catalog pagination",
      );
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects a repeated marker and bounds a nonterminating catalog", async () => {
    read.mockResolvedValue({ ports: [port(1)], ports_links: [next(1)] });
    await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow(
      "Repeated",
    );
    expect(read).toHaveBeenCalledTimes(2);
    read.mockReset();
    for (let n = 1; n <= 50; n++) {
      read.mockResolvedValueOnce({ ports: [port(n)], ports_links: [next(n)] });
    }
    await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow(
      "page budget",
    );
    expect(read).toHaveBeenCalledTimes(50);
  });

  it("rejects stale scope and unknown collections before contacting Neutron", async () => {
    guard.mockResolvedValueOnce({
      ok: false,
      result: {
        ok: false,
        status: "error",
        error: {
          code: "context-changed",
          message: "Project changed.",
          retryable: false,
        },
      },
    });
    await expect(listNovaNetworkCatalog(scope, "ports")).rejects.toThrow(
      "Project changed.",
    );
    await expect(
      listNovaNetworkCatalog(scope, "routers" as never),
    ).rejects.toThrow("Unknown");
    expect(read).not.toHaveBeenCalled();
  });
});
