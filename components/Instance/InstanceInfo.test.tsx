import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  InstanceDiagnostics,
  InstanceInfo,
} from "@/components/Instance/InstanceInfo";
import { instanceConfigurationQueryOptions } from "@/components/Instance/InstanceConfigurationFields";
import { serverGroupQueryOptions } from "@/hooks/queries/useNovaServerGroups";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
} from "@/lib/mutations";
import type { Server } from "@/types/openstack";

vi.mock("@/lib/openstack/nova-server-group-actions", () => ({
  getNovaServerGroup: vi.fn(),
  getNovaServerGroupMembers: vi.fn(),
  listNovaServerGroups: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-instance-configuration-actions", () => ({
  getNovaInstanceConfiguration: vi.fn(),
}));

function server(overrides: Partial<Server> = {}) {
  return {
    id: "server-a",
    tenant_id: "project-a",
    name: "application server",
    description: null,
    status: "ACTIVE",
    metadata: {},
    tags: [],
    created: "2026-11-21T08:00:00Z",
    key_name: "operator-key",
    config_drive: "",
    "OS-DCF:diskConfig": "AUTO",
    "OS-EXT-AZ:availability_zone": "nova",
    "OS-EXT-STS:power_state": 1,
    ...overrides,
  } as Server;
}

describe("instance information", () => {
  it("shows metadata and copyable project ID only in the collapsed diagnostics", () => {
    const instance = server({
      metadata: { deployment: "blue", optional: "" },
      "OS-EXT-STS:task_state": "spawning",
    });
    expect(
      renderToStaticMarkup(<InstanceInfo server={instance} />),
    ).not.toContain("deployment");

    const markup = renderToStaticMarkup(
      <InstanceDiagnostics server={instance} />,
    );
    expect(markup).toMatch(/<details class="group border-y"><summary/);
    expect(markup).toContain('aria-label="Copy project ID"');
    expect(markup).toContain("Spawning");
    expect(markup).toContain(">deployment<");
    expect(markup).toContain(">blue<");
    expect(markup).toContain(">optional<");
    expect(markup).toContain("Empty value");
  });

  it.each([
    ["east", "east"],
    [null, "Not pinned"],
    [undefined, "Not reported"],
  ])(
    "distinguishes the zone pin (%s) from the current availability zone",
    (pin, label) => {
      const client = new QueryClient();
      const scope = { projectId: "project-a", regionId: "RegionOne" };
      const instance = server({
        "OS-EXT-AZ:availability_zone": "current-zone",
      });
      client.setQueryData(
        instanceConfigurationQueryOptions(scope, instance.id).queryKey,
        mutationSuccess({
          data: {
            status: "available" as const,
            attachmentPolicySupport: { status: "supported" as const, message: "" },
            pinnedAvailabilityZone: pin,
            pinSupported: true,
            hostname: "web-01.example.org",
            qualifiedHostnamesSupported: true,
            schedulerHints: undefined,
          },
          message: "Instance configuration loaded.",
          scope,
        }),
      );
      const markup = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <InstanceInfo server={instance} {...scope} />
        </QueryClientProvider>,
      );
      expect(markup).toContain("Pinned availability zone");
      expect(markup).toContain(`>${label}<`);
      expect(markup).toContain(">current-zone<");
      expect(markup).toContain("Instance hostname");
      expect(markup).toContain(">web-01.example.org<");
    },
  );

  it("shows a hostname even when the pinned zone API is unsupported", () => {
    const client = new QueryClient();
    const scope = { projectId: "project-a", regionId: "RegionOne" };
    const instance = server();
    client.setQueryData(
      instanceConfigurationQueryOptions(scope, instance.id).queryKey,
      mutationSuccess({
        data: {
          status: "available" as const,
          attachmentPolicySupport: { status: "supported" as const, message: "" },
          pinSupported: false,
          pinnedAvailabilityZone: undefined,
          hostname: "web-01",
          qualifiedHostnamesSupported: false,
          schedulerHints: undefined,
        },
        message: "Instance configuration loaded.",
        scope,
      }),
    );
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <InstanceInfo server={instance} {...scope} />
      </QueryClientProvider>,
    );
    expect(markup).toContain(">Not supported<");
    expect(markup).toContain(">web-01<");
  });

  it("renders Nova tags as exact opaque values", () => {
    const markup = renderToStaticMarkup(
      <InstanceInfo server={server({ tags: ["env:test", "Team:Platform"] })} />,
    );

    expect(markup).toContain("env:test");
    expect(markup).toContain("Team:Platform");
    expect(markup).toContain('href="/compute/instances?tag=env%3Atest"');
    expect(markup).toContain('href="/compute/instances?tag=Team%3APlatform"');
  });

  it("renders a stable empty state when tags are absent", () => {
    const markup = renderToStaticMarkup(
      <InstanceInfo server={server({ tags: undefined })} />,
    );

    expect(markup).toContain("Tags");
    expect(markup).not.toContain("env:test");
  });

  it("distinguishes no group membership from membership Nova did not report", () => {
    const empty = renderToStaticMarkup(
      <InstanceInfo server={server({ server_groups: [] })} />,
    );
    const unknown = renderToStaticMarkup(<InstanceInfo server={server()} />);
    expect(empty).toContain("No server group");
    expect(unknown).toContain("Not reported");
    expect(unknown).not.toContain("No server group");
  });

  it("links only resolved groups and preserves an unavailable group's copyable ID", () => {
    const client = new QueryClient();
    const scope = { projectId: "project-a", regionId: "RegionOne" };
    const groupId = "00000000-0000-4000-8000-00000000001a";
    const unavailableId = "00000000-0000-4000-8000-00000000001b";
    client.setQueryData(
      serverGroupQueryOptions(scope, groupId).queryKey,
      mutationSuccess({
        data: {
          id: groupId,
          name: "spread workers",
          policy: "anti-affinity",
          project_id: scope.projectId,
          members: ["server-a"],
          rules: { max_server_per_host: 2 },
        },
        message: "Server group loaded.",
        scope,
      }),
    );
    client.setQueryData(
      serverGroupQueryOptions(scope, unavailableId).queryKey,
      mutationFailure(
        mutationErrorForStatus(404, "find the server group"),
        scope,
      ),
    );
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <InstanceInfo
          {...scope}
          server={server({
            server_groups: [groupId, groupId.toUpperCase(), unavailableId],
          })}
        />
      </QueryClientProvider>,
    );
    const href = `href="/compute/server-groups/${groupId}?project=project-a&amp;region=RegionOne"`;
    expect(markup.split(href)).toHaveLength(2);
    expect(markup).toContain("spread workers");
    expect(markup).toContain("Max 2 per host");
    expect(markup).not.toContain(
      `href="/compute/server-groups/${unavailableId}`,
    );
    expect(markup).toContain(unavailableId);
    expect(markup).toContain("Copy server group ID");
    expect(markup).toContain("Retry server group details");
    expect(markup).toContain("Group details unavailable");
  });

  it("does not make links from invalid membership IDs", () => {
    const markup = renderToStaticMarkup(
      <InstanceInfo server={server({ server_groups: ["malformed-id"] })} />,
    );
    expect(markup).toContain("Not reported");
    expect(markup).not.toContain("/compute/server-groups/");
  });
});
