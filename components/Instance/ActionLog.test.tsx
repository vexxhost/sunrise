import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionLog } from "./ActionLog";

vi.mock("@/lib/openstack/actions", () => ({ openstack: vi.fn() }));
vi.mock("@/lib/openstack/nova-actions", () => ({
  getServerConsoleOutputAction: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-tag-filter-actions", () => ({
  listProjectNovaServersByTags: vi.fn(),
}));
vi.mock("@/lib/openstack/nova-server-page-actions", () => ({
  listProjectNovaServerPage: vi.fn(),
}));

const scope = {
  regionId: "RegionOne",
  projectId: "project-a",
  serverId: "server-a",
};
const key = [scope.regionId, scope.projectId, "server-actions", scope.serverId];

function render(client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ActionLog {...scope} />
    </QueryClientProvider>,
  );
}

describe("ActionLog", () => {
  it("shows loading before the history arrives", () => {
    const markup = render(new QueryClient());
    expect(markup).toContain("Loading activity...");
    expect(markup).not.toContain("No actions recorded");
  });

  it("keeps unavailable history distinct from an empty history", async () => {
    const client = new QueryClient();
    await expect(
      client.fetchQuery({
        queryKey: key,
        retry: false,
        queryFn: async () => {
          throw new Error("backend message");
        },
      }),
    ).rejects.toThrow("backend message");
    const markup = render(client);
    expect(markup).toContain("Instance activity unavailable.");
    expect(markup).toContain("Retry activity");
    expect(markup).not.toContain("No actions recorded");
    expect(markup).not.toContain("backend message");
    client.setQueryData(key, []);
    expect(render(client)).toContain("No actions recorded for this instance.");
  });

  it("renders a collapsed keyboard button and a copy control for each request", () => {
    const client = new QueryClient();
    client.setQueryData(key, [
      {
        action: "create",
        request_id: "req-original",
        start_time: "2026-12-07T04:12:34Z",
      },
    ]);

    const markup = render(client);
    expect(markup).toMatch(
      /<button[^>]*aria-label="Events for create \(req-original\)"[^>]*aria-expanded="false"/,
    );
    expect(markup).toContain('aria-label="Copy request ID"');
    expect(markup).not.toContain('aria-label="Action events"');
  });
});
