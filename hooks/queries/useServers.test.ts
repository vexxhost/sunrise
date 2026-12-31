import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

vi.mock("@/lib/openstack/actions", () => ({
  openstack: vi.fn(),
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

import { openstack } from "@/lib/openstack/actions";
import { mutationFailure, mutationSuccess } from "@/lib/mutations";
import { getServerConsoleOutputAction } from "@/lib/openstack/nova-actions";
import {
  instanceListQueryOptions,
  serverConsoleOutputQueryOptions,
  serverInterfacesQueryOptions,
  serverQueryOptions,
  serversQueryOptions,
} from "@/hooks/queries/useServers";
import { listProjectNovaServersByTags } from "@/lib/openstack/nova-tag-filter-actions";
import { listProjectNovaServerPage } from "@/lib/openstack/nova-server-page-actions";

const mockedOpenstack = vi.mocked(openstack);
const mockedListByTags = vi.mocked(listProjectNovaServersByTags);

describe("serverConsoleOutputQueryOptions", () => {
  it.each(["permission-denied", "context-changed", "authentication-required"] as const)(
    "does not restore cached console output after %s",
    async (code) => {
      const scope = { projectId: "project-a", regionId: "RegionOne" };
      const success = (data: string) => mutationSuccess({ data, scope, message: "Loaded" });
      const unavailable = mutationFailure({
        code: "service-error",
        message: "Temporarily unavailable",
        retryable: true,
      });
      vi.mocked(getServerConsoleOutputAction)
        .mockReset()
        .mockResolvedValueOnce(success("previous log"))
        .mockResolvedValueOnce(unavailable)
        .mockResolvedValueOnce(mutationFailure({ code, message: "Access lost", retryable: false }))
        .mockResolvedValueOnce(unavailable)
        .mockResolvedValueOnce(success("fresh log"));

      const client = new QueryClient();
      const query = serverConsoleOutputQueryOptions(scope.regionId, scope.projectId, "server-a", 35);
      const read = () => client.fetchQuery({ ...query, staleTime: 0 });
      const cached = () => client.getQueryData(query.queryKey);

      await expect(read()).resolves.toBe("previous log");
      await expect(read()).rejects.toThrow("Temporarily unavailable");
      expect(cached()).toBe("previous log");
      await expect(read()).rejects.toThrow("Access lost");
      expect(cached()).toBeNull();
      await expect(read()).rejects.toThrow("Temporarily unavailable");
      expect(cached()).toBeNull();
      await expect(read()).resolves.toBe("fresh log");
      expect(cached()).toBe("fresh log");
    },
  );
});

it("only treats a valid empty Nova interface response as no attachments", async () => {
  mockedOpenstack
    .mockReset()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ interfaceAttachments: [{ port_id: "" }] })
    .mockResolvedValueOnce({ interfaceAttachments: [] });
  const query = serverInterfacesQueryOptions(
    "RegionOne",
    "project-a",
    "server-a",
  );
  const read = query.queryFn as () => Promise<unknown>;

  await expect(read()).rejects.toThrow("Unable to read instance interfaces.");
  await expect(read()).rejects.toThrow("Unable to read instance interfaces.");
  await expect(read()).resolves.toEqual([]);
});

describe("serversQueryOptions", () => {
  beforeEach(() => {
    mockedOpenstack.mockReset();
    mockedListByTags.mockReset();
  });

  it("propagates collection failures instead of returning an empty list", async () => {
    mockedOpenstack.mockResolvedValueOnce(null);
    const query = serversQueryOptions("RegionOne", "project-id");

    await expect((query.queryFn as () => Promise<unknown>)()).rejects.toThrow(
      "Unable to list servers",
    );
    expect(mockedOpenstack).toHaveBeenCalledWith(
      expect.objectContaining({ errorMode: "throw" }),
    );
  });

  it("reports a recoverable collection failure in the query without caching an empty list", async () => {
    mockedOpenstack.mockResolvedValueOnce(null).mockResolvedValueOnce({ servers: [] });
    const query = serversQueryOptions("RegionOne", "project-id", undefined, {
      errorMode: "return-null",
    });
    const client = new QueryClient();
    await expect(client.fetchQuery(query)).rejects.toThrow("Unable to list servers");
    expect(client.getQueryData(query.queryKey)).toBeUndefined();
    await expect(client.fetchQuery(query)).resolves.toEqual([]);
    expect(mockedOpenstack).toHaveBeenCalledWith(
      expect.objectContaining({ errorMode: "return-null" }),
    );
  });

  it("isolates filtered cache entries and delegates to the scoped action", async () => {
    const filter = { mode: "any", tags: ["env:test"] } as const;
    mockedListByTags.mockResolvedValueOnce([]);
    const query = serversQueryOptions("RegionOne", "project-id", filter);

    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-id",
      "servers",
      "any",
      "env:test",
    ]);
    await expect((query.queryFn as () => Promise<unknown>)()).resolves.toEqual(
      [],
    );
    expect(mockedListByTags).toHaveBeenCalledWith(
      "RegionOne",
      "project-id",
      filter,
    );
    expect(mockedOpenstack).not.toHaveBeenCalled();
  });
});

it("keeps an optional instance read failure out of the server cache", async () => {
  mockedOpenstack.mockReset().mockResolvedValueOnce(null);
  const query = serverQueryOptions("RegionOne", "project-id", "instance-id", {
    errorMode: "return-null",
  });
  const client = new QueryClient();
  await expect(client.fetchQuery(query)).rejects.toThrow("Server not found");
  expect(client.getQueryData(query.queryKey)).toBeUndefined();
  expect(mockedOpenstack).toHaveBeenCalledWith(
    expect.objectContaining({ errorMode: "return-null", path: "/servers/instance-id" }),
  );
});
describe("instanceListQueryOptions", () => {
  it("loads one page, uses a scoped list key, and starts a fresh generation on refresh", async () => {
    const page = { servers: [], nextCursor: "next" };
    const readPage = vi.mocked(listProjectNovaServerPage);
    readPage.mockReset().mockResolvedValue(page);
    const query = instanceListQueryOptions("RegionOne", "project-id");
    const queryClient = new QueryClient();
    const run = () => queryClient.fetchQuery({ ...query, staleTime: 0 });

    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-id",
      "servers",
      "instance-list",
    ]);
    const initial = await run();
    expect(initial).toMatchObject({ ...page, loadedCursors: [] });
    expect(readPage).toHaveBeenCalledExactlyOnceWith("RegionOne", "project-id");
    expect((await run()).generation).not.toBe(initial.generation);
  });

  it("uses the complete tag-filter request with no unfiltered continuation", async () => {
    const filter = { mode: "all", tags: ["env:test"] } as const;
    mockedListByTags.mockReset().mockResolvedValue([]);
    const query = instanceListQueryOptions("RegionOne", "project-id", filter);

    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-id",
      "servers",
      "instance-list",
      "all",
      "env:test",
    ]);
    await expect(
      (query.queryFn as () => Promise<unknown>)(),
    ).resolves.toMatchObject({
      servers: [],
      nextCursor: null,
      loadedCursors: [],
    });
    expect(mockedListByTags).toHaveBeenCalledExactlyOnceWith(
      "RegionOne",
      "project-id",
      filter,
    );
  });
});
