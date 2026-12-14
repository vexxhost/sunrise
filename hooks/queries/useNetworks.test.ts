import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

vi.mock("@/lib/openstack/actions", () => ({ openstack: vi.fn() }));
vi.mock("@/lib/openstack/neutron-address-group-actions", () => ({
  getProjectVisibleAddressGroup: vi.fn(),
  listProjectOwnedAddressGroups: vi.fn(),
  listProjectVisibleAddressGroups: vi.fn(),
}));
vi.mock("@/lib/openstack/neutron-ip-availability-actions", () => ({
  getNetworkIpAvailability: vi.fn(),
}));
vi.mock("@/lib/openstack/neutron-tag-filter-actions", () => ({
  listProjectNeutronResourcesByTags: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-network-catalog-actions", () => ({
  listNovaNetworkCatalog: vi.fn(),
}));

import {
  addressGroupQueryOptions,
  addressGroupsQueryOptions,
  availableNetworkZoneNames,
  isOwnedAddressGroup,
  instanceNetworkCatalogQueryOptions,
  invalidateNetworkRbacQueries,
  networkIpAvailabilityQueryOptions,
  networkAvailabilityZonesQueryOptions,
  networkSubnetCatalogQueryOptions,
  networksQueryOptions,
  neutronRbacInventoryQueryOptions,
  portNetworkCatalogQueryOptions,
  portsQueryOptions,
  routerGatewayCatalogQueryOptions,
  projectNetworksQueryOptions,
  projectAddressGroupsQueryOptions,
  subnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { openstack } from "@/lib/openstack/actions";
import {
  getProjectVisibleAddressGroup,
  listProjectOwnedAddressGroups,
  listProjectVisibleAddressGroups,
} from "@/lib/openstack/neutron-address-group-actions";
import { getNetworkIpAvailability } from "@/lib/openstack/neutron-ip-availability-actions";
import { listProjectNeutronResourcesByTags } from "@/lib/openstack/neutron-tag-filter-actions";
import { listNovaNetworkCatalog } from "@/lib/openstack/nova-network-catalog-actions";

const mockedOpenstack = vi.mocked(openstack);
const mockedGetProjectVisibleAddressGroup = vi.mocked(
  getProjectVisibleAddressGroup,
);
const mockedListProjectVisibleAddressGroups = vi.mocked(
  listProjectVisibleAddressGroups,
);
const mockedListProjectOwnedAddressGroups = vi.mocked(
  listProjectOwnedAddressGroups,
);
const mockedGetNetworkIpAvailability = vi.mocked(getNetworkIpAvailability);
const mockedListProjectNeutronResourcesByTags = vi.mocked(
  listProjectNeutronResourcesByTags,
);
const mockedNovaNetworkCatalog = vi.mocked(listNovaNetworkCatalog);

describe("Neutron query options", () => {
  beforeEach(() => {
    mockedOpenstack.mockReset();
    mockedGetProjectVisibleAddressGroup.mockReset();
    mockedListProjectOwnedAddressGroups.mockReset();
    mockedListProjectVisibleAddressGroups.mockReset();
    mockedGetNetworkIpAvailability.mockReset();
    mockedListProjectNeutronResourcesByTags.mockReset();
    mockedNovaNetworkCatalog.mockReset();
  });

  it.each(["shared", "gateway"] as const)(
    "invalidates %s grant views without touching other networks or regions",
    async (access) => {
      const client = new QueryClient();
      const region = "RegionOne";
      const inventory = neutronRbacInventoryQueryOptions(
        region,
        "recipient",
      ).queryKey;
      const changed = [
        region,
        "owner",
        "network",
        "network-a",
        "project-shares",
        access,
      ];
      const other = [region, "owner", "network", "network-b"];
      const differentRegion = neutronRbacInventoryQueryOptions(
        "RegionTwo",
        "recipient",
      ).queryKey;
      const shared = [region, "recipient", "shared-networks"];
      const external = [region, "recipient", "external-networks"];
      const nova = instanceNetworkCatalogQueryOptions(
        region,
        "recipient",
        "networks",
      ).queryKey;
      try {
        for (const key of [
          inventory,
          changed,
          other,
          differentRegion,
          shared,
          external,
          nova,
        ])
          client.setQueryData(key, []);
        await invalidateNetworkRbacQueries(client, region, "network-a", access);
        const stale = (key: readonly unknown[]) =>
          client.getQueryState(key)?.isInvalidated;
        expect([inventory, changed, nova].every(stale)).toBe(true);
        expect(stale(other)).toBe(false);
        expect(stale(differentRegion)).toBe(false);
        expect(stale(shared)).toBe(access === "shared");
        expect(stale(external)).toBe(access === "gateway");
      } finally {
        client.clear();
      }
    },
  );

  it("loads network IP availability through the scoped action", async () => {
    mockedGetNetworkIpAvailability.mockResolvedValue({
      status: "restricted",
    });
    const query = networkIpAvailabilityQueryOptions(
      "RegionOne",
      "project-a",
      "network-a",
    );

    await expect((query.queryFn as () => Promise<unknown>)()).resolves.toEqual({
      status: "restricted",
    });
    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-a",
      "network-ip-availability",
      "network-a",
    ]);
    expect(mockedGetNetworkIpAvailability).toHaveBeenCalledWith(
      "RegionOne",
      "project-a",
      "network-a",
    );
  });

  it("distinguishes an empty port network catalog from an unavailable one", async () => {
    const client = new QueryClient();
    const catalog = portNetworkCatalogQueryOptions("RegionOne", "project-a");
    try {
      mockedOpenstack.mockResolvedValueOnce(null);
      await expect(client.fetchQuery(catalog)).rejects.toThrow(
        "Could not load the port network catalog.",
      );
      expect(mockedOpenstack).toHaveBeenCalledTimes(1);
      expect(catalog.queryKey).toEqual([
        "RegionOne",
        "project-a",
        "networks",
        "port-catalog",
      ]);
      mockedOpenstack.mockResolvedValueOnce({ networks: [] });
      await expect(client.fetchQuery(catalog)).resolves.toEqual([]);
      expect(mockedOpenstack).toHaveBeenLastCalledWith({
        regionId: "RegionOne",
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/networks",
      });
    } finally {
      client.clear();
    }
  });

  it("keeps the existing empty-on-failure behavior for the generic network query", async () => {
    const client = new QueryClient();
    try {
      mockedOpenstack.mockResolvedValueOnce(null);
      await expect(
        client.fetchQuery(networksQueryOptions("RegionOne", "project-a")),
      ).resolves.toEqual([]);
    } finally {
      client.clear();
    }
  });

  it("retains the last good port network catalog on refresh failure", async () => {
    const client = new QueryClient();
    const catalog = portNetworkCatalogQueryOptions("RegionOne", "project-a");
    const networks = [{ id: "network-a", name: "Tenant network" }];
    try {
      mockedOpenstack.mockResolvedValueOnce({ networks });
      await client.fetchQuery(catalog);
      mockedOpenstack.mockResolvedValueOnce(null);
      await expect(client.fetchQuery(catalog)).rejects.toThrow(
        "Could not load the port network catalog.",
      );
      expect(client.getQueryData(catalog.queryKey)).toEqual(networks);
    } finally {
      client.clear();
    }
  });

  it("uses a separate strict external-network lookup for router gateways", async () => {
    const client = new QueryClient();
    const catalog = routerGatewayCatalogQueryOptions("RegionOne", "project-a");
    try {
      mockedOpenstack.mockResolvedValueOnce(null);
      await expect(client.fetchQuery(catalog)).rejects.toThrow(
        "Could not load the router network catalog.",
      );
      expect(mockedOpenstack).toHaveBeenCalledTimes(1);
      expect(mockedOpenstack).toHaveBeenCalledWith({
        regionId: "RegionOne",
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/networks?router%3Aexternal=true",
      });
      expect(catalog.queryKey).toEqual([
        "RegionOne",
        "project-a",
        "external-networks",
        "router-catalog",
      ]);
      mockedOpenstack.mockResolvedValueOnce({ networks: [] });
      await expect(client.fetchQuery(catalog)).resolves.toEqual([]);
    } finally {
      client.clear();
    }
  });

  it("reports a failed subnet lookup without widening the Networks list scope", async () => {
    const client = new QueryClient();
    const catalog = networkSubnetCatalogQueryOptions("RegionOne", "project-a");
    const owned = { id: "owned", project_id: "project-a" };
    const legacy = { id: "legacy", tenant_id: "project-a" };
    const foreign = { id: "foreign", project_id: "project-b" };
    try {
      expect(catalog.queryKey).not.toEqual(
        subnetsQueryOptions("RegionOne", "project-a").queryKey,
      );
      mockedOpenstack.mockResolvedValueOnce(null);
      await expect(client.fetchQuery(catalog)).rejects.toThrow(
        "Could not load the network subnet catalog.",
      );
      expect(mockedOpenstack).toHaveBeenCalledTimes(1);
      expect(mockedOpenstack).toHaveBeenCalledWith({
        regionId: "RegionOne",
        serviceType: "network",
        serviceName: "neutron",
        path: "/v2.0/subnets?project_id=project-a",
      });
      mockedOpenstack.mockResolvedValueOnce({
        subnets: [owned, legacy, foreign],
      });
      await expect(client.fetchQuery(catalog)).resolves.toEqual([owned, legacy]);
      mockedOpenstack.mockResolvedValueOnce({ subnets: [] });
      await expect(client.fetchQuery(catalog)).resolves.toEqual([]);
    } finally {
      client.clear();
    }
  });

  it("distinguishes an unavailable port catalog from a successful empty project", async () => {
    const query = instanceNetworkCatalogQueryOptions(
      "RegionOne",
      "project-a",
      "ports",
    );
    const read = query.queryFn as () => Promise<unknown>;
    mockedNovaNetworkCatalog
      .mockRejectedValueOnce(new Error("Incomplete networking catalog"))
      .mockResolvedValueOnce([]);

    await expect(read()).rejects.toThrow("Incomplete networking catalog");
    await expect(read()).resolves.toEqual([]);
    expect(query.queryKey).not.toEqual(
      portsQueryOptions("RegionOne", "project-a").queryKey,
    );
    expect(mockedNovaNetworkCatalog).toHaveBeenLastCalledWith(
      { regionId: "RegionOne", projectId: "project-a" },
      "ports",
    );
  });

  it("loads the availability-zone catalog through the constrained read action", async () => {
    mockedOpenstack.mockResolvedValue({
      availability_zones: [
        { name: "nova", resource: "network", state: "available" },
      ],
    });
    const query = networkAvailabilityZonesQueryOptions(
      "RegionOne",
      "project-a",
    );

    await expect((query.queryFn as () => Promise<unknown>)()).resolves.toEqual([
      { name: "nova", resource: "network", state: "available" },
    ]);
    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-a",
      "network-availability-zones",
    ]);
    expect(mockedOpenstack).toHaveBeenCalledWith({
      regionId: "RegionOne",
      serviceType: "network",
      serviceName: "neutron",
      path: "/v2.0/availability_zones",
    });
  });

  it("selects unique available zones for the requested resource", () => {
    expect(
      availableNetworkZoneNames(
        [
          { name: "nova-2", resource: "network", state: "available" },
          { name: "nova-1", resource: "network", state: "unavailable" },
          { name: "nova-2", resource: "network", state: "available" },
          { name: "nova-1", resource: "router", state: "available" },
        ],
        "network",
      ),
    ).toEqual(["nova-2"]);
  });

  it("loads visible, project-owned, and individual address groups", async () => {
    const group = {
      id: "address-group-a",
      name: "trusted",
      description: "",
      addresses: ["192.0.2.0/24"],
    };
    mockedListProjectVisibleAddressGroups.mockResolvedValue([group]);
    mockedListProjectOwnedAddressGroups.mockResolvedValue([group]);
    mockedGetProjectVisibleAddressGroup.mockResolvedValue(group);

    const collection = addressGroupsQueryOptions(
      "RegionOne",
      "project-a",
      true,
    );
    const projectCollection = projectAddressGroupsQueryOptions(
      "RegionOne",
      "project-a",
    );
    const detail = addressGroupQueryOptions(
      "RegionOne",
      "project-a",
      "address-group-a",
      true,
    );
    await expect(
      (collection.queryFn as () => Promise<unknown>)(),
    ).resolves.toEqual([
      expect.objectContaining({ id: "address-group-a", name: "trusted" }),
    ]);
    await expect(
      (projectCollection.queryFn as () => Promise<unknown>)(),
    ).resolves.toEqual([
      expect.objectContaining({ id: "address-group-a", name: "trusted" }),
    ]);
    await expect((detail.queryFn as () => Promise<unknown>)()).resolves.toEqual(
      expect.objectContaining({ id: "address-group-a", name: "trusted" }),
    );
    expect(mockedListProjectVisibleAddressGroups).toHaveBeenCalledWith(
      "RegionOne",
      "project-a",
      true,
    );
    expect(mockedListProjectOwnedAddressGroups).toHaveBeenCalledWith(
      "RegionOne",
      "project-a",
    );
    expect(mockedGetProjectVisibleAddressGroup).toHaveBeenCalledWith(
      "RegionOne",
      "project-a",
      "address-group-a",
      true,
    );
  });

  it("derives ownership from the project-filtered collection when policy omits owner fields", () => {
    const owned = {
      id: "address-group-a",
      name: "owned",
      description: "",
      addresses: [],
    };
    const shared = { ...owned, id: "address-group-b", name: "shared" };

    expect(isOwnedAddressGroup(owned, "project-a", [owned])).toBe(true);
    expect(isOwnedAddressGroup(shared, "project-a", [owned])).toBe(false);
    expect(
      isOwnedAddressGroup(
        { ...shared, project_id: "project-a" },
        "project-a",
        [],
      ),
    ).toBe(true);
    expect(
      isOwnedAddressGroup({ ...owned, project_id: "project-b" }, "project-a", [
        owned,
      ]),
    ).toBe(false);
  });

  it("loads filtered collections through the scoped tag action", async () => {
    const filter = { mode: "all" as const, tags: ["env:test"] };
    mockedListProjectNeutronResourcesByTags.mockResolvedValue([
      { id: "network-a", project_id: "project-a", name: "private" },
    ]);

    const networks = projectNetworksQueryOptions(
      "RegionOne",
      "project-a",
      filter,
    );
    await expect(
      (networks.queryFn as () => Promise<unknown>)(),
    ).resolves.toEqual([
      expect.objectContaining({ id: "network-a", name: "private" }),
    ]);
    expect(networks.queryKey).toEqual([
      "RegionOne",
      "project-a",
      "project-networks",
      "all",
      "env:test",
    ]);
    expect(mockedListProjectNeutronResourcesByTags).toHaveBeenCalledWith(
      "RegionOne",
      "project-a",
      "network",
      filter,
    );
    expect(mockedOpenstack).not.toHaveBeenCalled();
  });

  it("keeps unfiltered collection query keys and reads unchanged", async () => {
    mockedOpenstack.mockResolvedValue({ ports: [] });
    const ports = portsQueryOptions("RegionOne", "project-a");

    await expect((ports.queryFn as () => Promise<unknown>)()).resolves.toEqual(
      [],
    );
    expect(ports.queryKey).toEqual(["RegionOne", "project-a", "ports"]);
    expect(mockedListProjectNeutronResourcesByTags).not.toHaveBeenCalled();
    expect(mockedOpenstack).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v2.0/ports?project_id=project-a",
      }),
    );
  });
});
