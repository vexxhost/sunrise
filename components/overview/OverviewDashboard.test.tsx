import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OverviewDashboard,
  quickAccessForDestinations,
} from "@/components/overview/OverviewDashboard";
import { PersonalResources } from "@/components/overview/PersonalResources";
import { ProjectHealth } from "@/components/overview/ProjectHealth";
import { RecentOperations } from "@/components/overview/RecentOperations";
import { buildNavigationDestinations } from "@/lib/navigation-destinations";
import { notificationEntryHref } from "@/lib/notification-history";
import { createOperationMessage } from "@/lib/operation-messages";
import type {
  OperationalSignal,
  OperationalSource,
} from "@/lib/openstack/operational";
import type { OverviewService } from "@/lib/openstack/overview";
import { parseServicePolicy } from "@/lib/service-policy";

const useOperations = vi.hoisted(() => vi.fn());
vi.mock("@/components/operations/OperationsProvider", () => ({
  useOperations,
}));

beforeEach(() => {
  useOperations.mockReturnValue({ messages: [] });
});

const catalog = [
  {
    name: "nova",
    type: "compute",
    endpoints: [
      {
        id: "nova-public",
        interface: "public",
        region: "RegionOne",
        url: "https://nova.example/v2.1",
      },
    ],
  },
  {
    name: "glance",
    type: "image",
    endpoints: [
      {
        id: "glance-public",
        interface: "public",
        region: "RegionOne",
        url: "https://glance.example",
      },
    ],
  },
  {
    name: "cinderv3",
    type: "volumev3",
    endpoints: [
      {
        id: "cinder-public",
        interface: "public",
        region: "RegionOne",
        url: "https://cinder.example/v3/project",
      },
    ],
  },
  {
    name: "s3",
    type: "object-storage-s3",
    endpoints: [
      {
        id: "s3-public",
        interface: "public",
        region: "RegionOne",
        url: "https://s3.example",
      },
    ],
  },
];

describe("overview quick access", () => {
  it("follows destination-level service policy", () => {
    const destinations = buildNavigationDestinations(
      catalog,
      "RegionOne",
      parseServicePolicy({
        disabledServices: "image,volume",
        objectStorageBackends: "swift,s3",
      }),
    );

    expect(
      quickAccessForDestinations(destinations).map(({ label }) => label),
    ).toEqual(["Instances", "Buckets"]);
  });

  it("does not expose S3-only shortcuts when Swift is selected", () => {
    const destinations = buildNavigationDestinations(
      [
        ...catalog,
        {
          name: "swift",
          type: "object-storage",
          endpoints: [
            {
              id: "swift-public",
              interface: "public",
              region: "RegionOne",
              url: "https://swift.example/v1/AUTH_project",
            },
          ],
        },
      ],
      "RegionOne",
      parseServicePolicy({ objectStorageBackends: "swift,s3" }),
    );

    expect(
      quickAccessForDestinations(destinations).map(({ label }) => label),
    ).not.toContain("Buckets");
  });
});

const resourceCheck: OperationalSource = {
  id: "compute",
  label: "Compute",
  href: "/compute/instances",
  status: "available",
};

const quotaCheck: OverviewService = {
  ...resourceCheck,
  id: "compute",
  metrics: [],
};

describe("overview project priorities", () => {
  it("places health and recent operations before shortcuts and omits empty personalization", () => {
    const destinations = buildNavigationDestinations(
      catalog,
      "RegionOne",
      parseServicePolicy({}),
    );
    const html = renderToStaticMarkup(
      <OverviewDashboard
        services={[]}
        operationalFeed={{ signals: [], sources: [] }}
        serviceDirectory={[]}
        navigationDestinations={destinations}
        pinnedResources={[]}
        recentResources={[]}
      />,
    );
    const headings = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(
      (match) => match[1],
    );
    expect(headings.slice(0, 3)).toEqual([
      "Project health",
      "Recent operations",
      "Quick access",
    ]);
    expect(headings).not.toContain("Your resources");
    expect(html).toContain("No recent operations in this session");
  });

  it("does not imply a healthy project when none of the checks are available", () => {
    const html = renderToStaticMarkup(
      <ProjectHealth
        feed={{
          signals: [],
          sources: [{ ...resourceCheck, status: "unavailable" }],
        }}
        quotaServices={[{ ...quotaCheck, status: "forbidden" }]}
      />,
    );
    expect(html).toContain("No checks available");
    expect(html).toContain("0 of 2 available");
    expect(html).toContain("Permission required");
    expect(html).not.toContain("No issues detected");
    expect(html).not.toContain("text-status-success");
  });

  it("distinguishes partial quota coverage from complete checks", () => {
    const feed = { signals: [], sources: [resourceCheck] };
    const partial = renderToStaticMarkup(
      <ProjectHealth
        feed={feed}
        quotaServices={[{ ...quotaCheck, status: "forbidden" }]}
      />,
    );
    const complete = renderToStaticMarkup(
      <ProjectHealth feed={feed} quotaServices={[quotaCheck]} />,
    );
    expect(partial).toContain("No issues detected in available checks");
    expect(partial).toContain("1 of 2 available");
    expect(complete).toContain("No issues detected");
    expect(complete).toContain("2 of 2 available");
    expect(complete).not.toContain("in available checks");
  });

  it("keeps all issue links reachable when there are more than four results", () => {
    const signals = Array.from(
      { length: 5 },
      (_, index): OperationalSignal => ({
        id: `check-${index}`,
        title: `Issue ${index}`,
        severity: index === 0 ? "critical" : "warning",
        category: "resource",
        service: "Compute",
        detail: "Inspect the instance.",
        href: `/compute/instances/instance-${index}/overview`,
      }),
    );
    const html = renderToStaticMarkup(
      <ProjectHealth
        feed={{ signals, sources: [resourceCheck] }}
        quotaServices={[]}
      />,
    );
    expect(html).toContain("1 critical");
    expect(html).toContain("4 warnings");
    expect(html).toContain("1 more issue");
    expect(html).toMatch(
      /<details[^>]*>.*href="\/compute\/instances\/instance-4\/overview"/,
    );
  });

  it("shows only populated resource lists and uses the actual pin state for recent resources", () => {
    const resource = {
      kind: "instance" as const,
      id: "instance-a",
      name: "QA instance",
      projectId: "project-a",
      regionId: "RegionOne",
      updatedAt: 1,
    };
    const pinnedOnly = renderToStaticMarkup(
      <PersonalResources initialPinned={[resource]} initialRecent={[]} />,
    );
    const pinnedAndRecent = renderToStaticMarkup(
      <PersonalResources
        initialPinned={[resource]}
        initialRecent={[resource]}
      />,
    );
    expect(pinnedOnly).not.toContain("Recently viewed");
    expect(
      pinnedAndRecent.match(/aria-label="Unpin QA instance"/g),
    ).toHaveLength(2);
  });

  it("prioritizes pending work and the most recent outcomes, linking through notification history", () => {
    const request = {
      kind: "volume-create" as const,
      scope: { projectId: "project-a", regionId: "RegionOne" },
      resourceId: "03307446-dde1-4560-afef-185b7f287785",
      name: "Pending volume",
    };
    const pending = createOperationMessage(request, 1, 1);
    const completed = {
      ...createOperationMessage({ ...request, name: "Latest result" }, 2, 2),
      state: "succeeded" as const,
      completedAt: 6,
    };
    const older = {
      ...completed,
      key: "older",
      name: "Earlier result",
      completedAt: 3,
    };
    const dismissed = {
      ...completed,
      key: "dismissed",
      name: "Dismissed result",
      dismissed: true,
    };
    useOperations.mockReturnValue({
      messages: [older, dismissed, completed, pending],
    });

    const html = renderToStaticMarkup(<RecentOperations />);
    expect(html.indexOf("Pending volume")).toBeLessThan(
      html.indexOf("Latest result"),
    );
    expect(html.indexOf("Latest result")).toBeLessThan(
      html.indexOf("Earlier result"),
    );
    expect(html).not.toContain("Dismissed result");
    expect(html).toContain(`href="${notificationEntryHref(completed.key)}"`);
    expect(html).not.toContain(`href="/compute/volumes/${request.resourceId}"`);
  });
});
