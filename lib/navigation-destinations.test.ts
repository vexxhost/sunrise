import { describe, expect, it, vi } from "vitest";
import {
  buildNavigationDestinations,
  commandPaletteFilter,
  MAX_FAVORITE_DESTINATIONS,
  parseFavoriteDestinationIds,
  serviceDirectorySearchTerms,
  toggleFavoriteDestination,
} from "@/lib/navigation-destinations";
import { parseServicePolicy } from "@/lib/service-policy";

const catalog = [
  {
    name: "nova",
    type: "compute",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://nova.example.test",
      },
    ],
  },
  {
    name: "cinderv3",
    type: "volumev3",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://cinder.example.test/v3",
      },
    ],
  },
];

describe("navigation destinations", () => {
  it("resolves each page against its own service catalog entry", () => {
    const destinations = buildNavigationDestinations(catalog, "RegionOne");

    expect(
      destinations.find(({ id }) => id === "compute.instances")?.status,
    ).toBe("available");
    expect(
      destinations.find(({ id }) => id === "compute.volumes")?.status,
    ).toBe("available");
    expect(
      destinations.find(({ id }) => id === "networking.networks")?.status,
    ).toBe("unavailable");
    expect(
      destinations.find(({ id }) => id === "networking.networks"),
    ).toMatchObject({
      href: "/networking/networks",
      service: "networking",
      group: "Networking",
    });
  });

  it("keeps destinations usable when catalog availability is unknown", () => {
    expect(
      buildNavigationDestinations(null, "RegionOne").every(
        ({ status }) => status === "unknown",
      ),
    ).toBe(true);
  });

  it("discovers volume backups separately from snapshots and respects Block Storage policy", () => {
    const backups = buildNavigationDestinations(catalog, "RegionOne").find(({ id }) => id === "compute.backups");
    expect(backups).toMatchObject({ href: "/compute/backups", status: "available", group: "Block storage" });
    expect(commandPaletteFilter(backups?.keywords.join(" ") ?? "", "incremental")).toBeGreaterThan(0);
    expect(buildNavigationDestinations(catalog, "RegionOne", parseServicePolicy({ disabledServices: "volume" })))
      .not.toContainEqual(expect.objectContaining({ id: "compute.backups" }));
  });

  it("includes the RBAC inventory only for enabled Networking and finds it by delegation", () => {
    const destinations = buildNavigationDestinations(null, "RegionOne");
    const rbac = destinations.find(
      ({ id }) => id === "networking.rbac-policies",
    );
    expect(rbac).toMatchObject({
      href: "/networking/rbac-policies",
      service: "networking",
    });
    expect(
      commandPaletteFilter(rbac?.keywords.join(" ") ?? "", "delegation"),
    ).toBeGreaterThan(0);
    const disabled = buildNavigationDestinations(
      null,
      "RegionOne",
      parseServicePolicy({ disabledServices: "network" }),
    );
    expect(disabled).not.toContainEqual(
      expect.objectContaining({ id: "networking.rbac-policies" }),
    );
  });

  it.each(["subnet-pools", "address-scopes"])("makes %s discoverable by IPAM and hides it when Networking is disabled", (page) => {
    const destination = buildNavigationDestinations(null, "RegionOne").find(({ id }) => id === `networking.${page}`);
    expect(destination).toMatchObject({ href: `/networking/${page}`, service: "networking" });
    expect(commandPaletteFilter(destination?.keywords.join(" ") ?? "", "ipam")).toBeGreaterThan(0);
    const disabled = buildNavigationDestinations(null, "RegionOne", parseServicePolicy({ disabledServices: "network" }));
    expect(disabled).not.toContainEqual(expect.objectContaining({ id: `networking.${page}` }));
  });

  it("removes disabled services and S3-only pages in Swift mode", () => {
    const swiftCatalog = [
      ...catalog,
      {
        name: "object-storage",
        type: "object-storage",
        endpoints: [
          {
            interface: "public",
            region: "RegionOne",
            url: "https://swift.example.test",
          },
        ],
      },
    ];
    const destinations = buildNavigationDestinations(
      swiftCatalog,
      "RegionOne",
      parseServicePolicy({
        disabledServices: "network",
        objectStorageBackends: "swift,s3",
      }),
    );

    expect(destinations.some(({ id }) => id === "networking.networks")).toBe(
      false,
    );
    expect(
      destinations.some(({ id }) => id === "networking.load-balancers"),
    ).toBe(true);
    expect(
      destinations.some(({ service }) => service === "object-storage"),
    ).toBe(false);
  });

  it("disables Cinder destinations without hiding Nova or Glance", () => {
    const destinations = buildNavigationDestinations(
      catalog,
      "RegionOne",
      parseServicePolicy({ disabledServices: "volume" }),
    );
    const ids = destinations.map(({ id }) => id);

    expect(ids).toContain("compute.instances");
    expect(ids).toContain("compute.images");
    expect(ids).not.toContain("compute.volumes");
    expect(ids).not.toContain("compute.snapshots");
  });

  it("accepts only known, unique, bounded favorite IDs", () => {
    const many = Array.from(
      { length: MAX_FAVORITE_DESTINATIONS + 5 },
      (_, index) => (index % 2 ? "compute.volumes" : "compute.instances"),
    );

    expect(
      parseFavoriteDestinationIds([
        "compute.instances",
        "unknown.destination",
        "compute.instances",
        "compute.volumes",
      ]),
    ).toEqual(["compute.instances", "compute.volumes"]);
    expect(parseFavoriteDestinationIds(many)).toHaveLength(2);
  });

  it("migrates saved networking favorites from their former Compute IDs", () => {
    expect(
      parseFavoriteDestinationIds([
        "compute.networks",
        "compute.topology",
        "networking.networks",
      ]),
    ).toEqual(["networking.networks", "networking.topology"]);
  });

  it("adds the newest favorite first and toggles existing favorites off", () => {
    expect(
      toggleFavoriteDestination(["compute.instances"], "compute.volumes"),
    ).toEqual(["compute.volumes", "compute.instances"]);
    expect(
      toggleFavoriteDestination(
        ["compute.volumes", "compute.instances"],
        "compute.volumes",
      ),
    ).toEqual(["compute.instances"]);
  });

  it("matches complete search tokens without unrelated fuzzy results", () => {
    expect(
      commandPaletteFilter(
        "Volumes Persistent block-storage disks cinder ebs",
        "disk",
      ),
    ).toBeGreaterThan(0);
    expect(
      commandPaletteFilter(
        "Create cluster template Define reusable Kubernetes defaults",
        "disk",
      ),
    ).toBe(0);
    expect(
      commandPaletteFilter(
        "Instances Virtual machines nova ec2 vm",
        "virtual vm",
      ),
    ).toBeGreaterThan(0);
  });

  it.each(["route53", "Route 53"])(
    "finds the DNS service with the AWS alias %s",
    (alias) => {
      const value = ["DNS", ...serviceDirectorySearchTerms.dns].join(" ");
      expect(commandPaletteFilter(value, alias)).toBeGreaterThan(0);
    },
  );

  it("uses locale-independent case folding", () => {
    const localeLowerCase = vi
      .spyOn(String.prototype, "toLocaleLowerCase")
      .mockImplementation(function (this: string) {
        return this.replaceAll("I", "ı").toLowerCase();
      });

    try {
      expect(
        commandPaletteFilter("Instances Active", "instances active"),
      ).toBeGreaterThan(0);
      expect(localeLowerCase).not.toHaveBeenCalled();
    } finally {
      localeLowerCase.mockRestore();
    }
  });
});
