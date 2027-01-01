import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: vi.fn() }));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: vi.fn(),
}));
vi.mock("@/lib/openstack/catalog", () => ({ getServiceEndpoint: vi.fn() }));

import { guardMutationContext } from "@/lib/mutation-context";
import { getServiceEndpoint } from "./catalog";
import {
  listNeutronPortReferences,
  listNovaAttachedNetworks,
  listNovaNetworkCatalog,
  loadFloatingIpTargetCatalog,
} from "./nova-network-catalog-actions";
import { openstackRequest } from "./request-server";
import { MAX_NEUTRON_PORT_REFERENCES, neutronPortReferenceIds } from "./neutron-port-references";

const guard = vi.mocked(guardMutationContext);
const read = vi.mocked(openstackRequest);
const endpoint = vi.mocked(getServiceEndpoint);
const neutronUrl = "https://network.example.test";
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
    guard.mockResolvedValue({
      ok: true,
      context: { scope, projectToken: "scoped-token" },
    });
    endpoint.mockResolvedValue(neutronUrl);
  });

  it("reads the exact project-visible network and returns only its name and type", async () => {
    read.mockResolvedValue({
      network: {
        id: id(1),
        name: "Shared network",
        "router:external": false,
        project_id: "different-owner",
        "provider:physical_network": "operator-only",
      },
    });
    await expect(
      listNovaAttachedNetworks(scope, [id(1), id(1)]),
    ).resolves.toEqual([
      {
        id: id(1),
        name: "Shared network",
        "router:external": false,
      },
    ]);
    expect(guard).toHaveBeenCalledWith(scope);
    expect(endpoint).toHaveBeenCalledExactlyOnceWith(
      scope.regionId,
      "network",
      "neutron",
      "scoped-token",
    );
    expect(read).toHaveBeenCalledExactlyOnceWith({
      regionId: scope.regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: `/v2.0/networks/${id(1)}`,
      errorMode: "throw",
      endpointOverride: neutronUrl,
    });
  });

  it("does not infer an internal network from a missing external flag", async () => {
    read.mockResolvedValue({ network: { id: id(1) } });
    await expect(listNovaAttachedNetworks(scope, [id(1)])).resolves.toEqual([
      { id: id(1) },
    ]);
  });

  it("retains only readable networks with matching identifiers", async () => {
    read.mockResolvedValueOnce({
      network: { id: id(1), name: "Internal", "router:external": false },
    });
    read.mockRejectedValueOnce(new Error("Forbidden"));
    read.mockResolvedValueOnce({
      network: { id: id(4), name: "Different network" },
    });
    await expect(
      listNovaAttachedNetworks(scope, [id(1), id(2), id(3)]),
    ).resolves.toEqual([
      { id: id(1), name: "Internal", "router:external": false },
    ]);
    expect(endpoint).toHaveBeenCalledOnce();
  });

  it("rejects invalid IDs before reading from Neutron", async () => {
    await expect(
      listNovaAttachedNetworks(scope, ["../ports"]),
    ).rejects.toThrow();
    expect(endpoint).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("does not fetch an attached network for a stale project scope", async () => {
    guard.mockResolvedValue({
      ok: false,
      result: {
        ok: false,
        status: "error",
        error: {
          code: "context-changed",
          message: "The active project changed.",
          retryable: true,
        },
      },
    });
    await expect(listNovaAttachedNetworks(scope, [id(1)])).rejects.toThrow(
      "active project changed",
    );
    expect(endpoint).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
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

  it("keeps the external filter across pages and rejects an incomplete target catalog", async () => {
    read.mockImplementation(async ({ path }) => {
      if (path.startsWith("/v2.0/ports?")) return { ports: [port(3)] };
      return path.includes("marker=")
        ? { networks: [port(2)] }
        : { networks: [port(1)], networks_links: [next(1, "networks")] };
    });
    await expect(loadFloatingIpTargetCatalog(scope)).resolves.toEqual({
      ports: [port(3)], externalNetworkIds: [id(1), id(2)],
    });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({
      path: `/v2.0/networks?limit=200&router%3Aexternal=true&marker=${id(1)}`,
    }));
    read.mockImplementation(async ({ path }) =>
      path.startsWith("/v2.0/ports?") ? { ports: [port(3)] } : null,
    );
    await expect(loadFloatingIpTargetCatalog(scope)).resolves.toBeNull();
  });

  it("deduplicates exact port reads, preserving only same-project names with matching IDs", async () => {
    read
      .mockResolvedValueOnce({ port: { ...port(1), name: "  workload  ", binding_host: "internal-host" } })
      .mockResolvedValueOnce({ port: { ...port(2), tenant_id: "another-project" } })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ port: { ...port(5), name: "Wrong ID" } });
    await expect(listNeutronPortReferences(scope, [id(1), id(1), id(2), id(3), id(4)])).resolves.toEqual([
      { id: id(1), name: "workload" },
    ]);
    expect(read.mock.calls.map(([options]) => options.path)).toEqual(
      [1, 2, 3, 4].map((n) => `/v2.0/ports/${id(n)}`),
    );
  });

  it("bounds and validates port references without dropping the associated port", async () => {
    const association = id(999);
    const related = Array.from({ length: 130 }, (_, index) => id(index + 1));
    const ids = neutronPortReferenceIds(association, [association, "bad ID", ...related]);
    expect(ids).toHaveLength(MAX_NEUTRON_PORT_REFERENCES);
    expect(ids).toContain(association);
    expect(ids).not.toContain("bad ID");
    await expect(listNeutronPortReferences(scope, related)).resolves.toEqual([]);
    await expect(listNeutronPortReferences(scope, ["../ports"])).resolves.toEqual([]);
    expect(guard).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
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
