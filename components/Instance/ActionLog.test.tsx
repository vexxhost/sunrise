import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { mutationSuccess } from "@/lib/mutations";
import { novaActivityKeys } from "@/lib/openstack/nova-activity";
import { ActionLog } from "./ActionLog";

vi.mock("@/lib/openstack/actions", () => ({ openstack: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/openstack/nova-activity-actions", () => ({
  getNovaInstanceActivityRequest: vi.fn(),
  listNovaInstanceActivityPage: vi.fn(),
}));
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
const key = novaActivityKeys(scope.regionId, scope.projectId, scope.serverId).page(null);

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
    client.setQueryData(key, mutationSuccess({ scope, data: { actions: [], nextCursor: null }, message: "Loaded" }));
    expect(render(client)).toContain("No actions recorded for this instance.");
  });

  it("renders a collapsed keyboard button and a copy control for each request", () => {
    const client = new QueryClient();
    const requestId = "req-00000000-0000-4000-8000-000000000001";
    client.setQueryData(key, mutationSuccess({
      scope,
      message: "Loaded",
      data: {
        actions: [{ action: "create", request_id: requestId, start_time: "2026-12-07T04:12:34Z" }],
        nextCursor: requestId,
      },
    }));

    const markup = render(client);
    expect(markup).toContain(`aria-label="Events for create (${requestId})"`);
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain(`href="/compute/instances/server-a/action-log?request=${requestId}"`);
    expect(markup).toContain('aria-label="Copy request ID"');
    expect(markup).toContain('aria-label="Next activity page"');
    expect(markup).not.toContain('aria-label="Action events"');
  });
});
