import { describe, expect, it } from "vitest";
import {
  buildCreateActions,
  createActionIntentClearedHref,
  createActionsForService,
  isCreateActionRequested,
} from "@/lib/create-actions";
import type { OpenStackCatalogService } from "@/lib/openstack/catalog";
import { parseServicePolicy } from "@/lib/service-policy";

const catalog: OpenStackCatalogService[] = [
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
    name: "keystone",
    type: "identity",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://identity.example.test",
      },
    ],
  },
  {
    name: "s3",
    type: "object-storage-s3",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://rgw.example.test",
      },
    ],
  },
  {
    name: "manilav2",
    type: "sharev2",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://manila.example.test",
      },
    ],
  },
  {
    name: "octavia",
    type: "load-balancer",
    endpoints: [
      {
        interface: "public",
        region: "RegionOne",
        url: "https://octavia.example.test",
      },
    ],
  },
];

function build(
  overrides: Partial<Parameters<typeof buildCreateActions>[0]> = {},
) {
  return buildCreateActions({
    catalog,
    catalogStatus: "available",
    objectStorageRole: { status: "active", message: "Using ProjectRole" },
    policy: parseServicePolicy({ objectStorageBackends: "s3" }),
    projectId: "project-a",
    regionId: "RegionOne",
    ...overrides,
  });
}

describe("create action availability", () => {
  it("uses the exact backing service instead of the landing-page service", () => {
    const actions = build();

    expect(actions.find(({ id }) => id === "instance")?.capability.status).toBe(
      "available",
    );
    expect(actions.find(({ id }) => id === "volume")?.capability.status).toBe(
      "unavailable",
    );
    expect(actions.find(({ id }) => id === "network")?.capability.status).toBe(
      "unavailable",
    );
  });

  it("requires active RGW credentials before offering Object Storage creation", () => {
    const objectStorageActions = build({
      objectStorageRole: {
        status: "authentication-required",
        message: "Sign in to Object Storage",
      },
    }).filter(({ service }) => service === "object-storage");

    expect(objectStorageActions).toHaveLength(2);
    expect(
      objectStorageActions.every(
        ({ capability }) =>
          capability.status === "unavailable" &&
          capability.message === "Sign in to Object Storage",
      ),
    ).toBe(true);
  });

  it("keeps permissions unknown until the service handles the mutation", () => {
    const instance = build().find(({ id }) => id === "instance");

    expect(instance?.capability).toMatchObject({
      status: "available",
      permission: "unknown",
    });
    expect(instance?.capability.message).toContain("verified when you submit");
  });

  it("disables every action without an active project", () => {
    expect(
      build({ projectId: null }).every(
        ({ capability }) => capability.status === "unavailable",
      ),
    ).toBe(true);
  });

  it("recomputes service availability for the active region", () => {
    const actions = build({ regionId: "RegionTwo" });

    expect(
      actions.every(({ capability }) => capability.status === "unavailable"),
    ).toBe(true);
    expect(actions[0]?.capability.message).toContain("RegionTwo");
  });

  it("advertises implemented Shared File System creation", () => {
    const actions = build();

    expect(actions.find(({ id }) => id === "share")?.capability.status).toBe(
      "available",
    );
    expect(
      actions.find(({ id }) => id === "share-network")?.capability.status,
    ).toBe("available");
    expect(
      actions.find(({ id }) => id === "load-balancer")?.capability.status,
    ).toBe("available");
  });

  it("omits disabled services and S3-only actions in Swift mode", () => {
    const actions = build({
      catalog: [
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
      ],
      policy: parseServicePolicy({
        disabledServices: "identity",
        objectStorageBackends: "swift,s3",
      }),
    });

    expect(actions.some(({ service }) => service === "identity")).toBe(false);
    expect(actions.some(({ service }) => service === "object-storage")).toBe(
      false,
    );
  });

  it("disables Cinder actions without hiding Nova or Glance", () => {
    const actions = build({
      policy: parseServicePolicy({ disabledServices: "volume" }),
    });
    const ids = actions.map(({ id }) => id);

    expect(ids).toContain("instance");
    expect(ids).toContain("image");
    expect(ids).not.toContain("volume");
    expect(ids).not.toContain("snapshot");
  });

  it("filters service actions and validates URL intents", () => {
    expect(createActionsForService(build(), "object-storage")).toHaveLength(2);
    expect(createActionsForService(build(), "identity")).toHaveLength(1);
    expect(
      createActionsForService(build(), "networking").map(
        ({ service, href }) => ({ service, href }),
      ),
    ).toEqual([
      { service: "networking", href: "/networking/networks?create=network" },
      { service: "networking", href: "/networking/routers?create=router" },
      { service: "networking", href: "/networking/ports?create=port" },
      {
        service: "networking",
        href: "/networking/floating-ips?create=floating-ip",
      },
      {
        service: "networking",
        href: "/networking/security-groups?create=security-group",
      },
      {
        service: "networking",
        href: "/networking/address-groups?create=address-group",
      },
      {
        service: "networking",
        href: "/networking/load-balancers?create=load-balancer",
      },
    ]);
    expect(isCreateActionRequested("instance", "instance")).toBe(true);
    expect(isCreateActionRequested(["volume", "instance"], "volume")).toBe(
      true,
    );
    expect(isCreateActionRequested(undefined, "instance")).toBe(false);
  });

  it("removes only the create action intent from a route", () => {
    expect(
      createActionIntentClearedHref(
        "https://sunrise.example/compute/instances?create=instance&filter=active#servers",
      ),
    ).toBe("/compute/instances?filter=active#servers");
    expect(
      createActionIntentClearedHref("/compute/instances?filter=active#servers"),
    ).toBeNull();
    expect(
      createActionIntentClearedHref(
        "/compute/instances?create=instance&bootSnapshot=abc&filter=active",
      ),
    ).toBe("/compute/instances?filter=active");
  });
});
