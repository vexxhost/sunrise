import { hydrate, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  unstableRethrow: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  unstable_rethrow: mocks.unstableRethrow,
}));

import { dehydrateQueryClient, hydrateQueries } from "@/lib/query-hydration";
import { makeQueryClient } from "@/lib/query-client";

describe("query hydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps successful queries in the server query client", async () => {
    const queryClient = { fetchQuery: vi.fn().mockResolvedValue(["ready"]) };

    await hydrateQueries(queryClient as never, [{ queryKey: ["resource"] }]);

    expect(queryClient.fetchQuery).toHaveBeenCalledWith({
      queryKey: ["resource"],
    });
    expect(mocks.unstableRethrow).not.toHaveBeenCalled();
  });

  it("passes framework navigation errors back to Next.js", async () => {
    const redirect = new Error("NEXT_REDIRECT");
    const queryClient = { fetchQuery: vi.fn().mockRejectedValue(redirect) };
    mocks.unstableRethrow.mockImplementationOnce(() => {
      throw redirect;
    });

    await expect(
      hydrateQueries(queryClient as never, [{ queryKey: ["resource"] }]),
    ).rejects.toBe(redirect);
    expect(mocks.unstableRethrow).toHaveBeenCalledWith(redirect);
  });

  it("leaves ordinary query errors for a client retry", async () => {
    const failure = new Error("Manila unavailable");
    const queryClient = { fetchQuery: vi.fn().mockRejectedValue(failure) };

    await expect(
      hydrateQueries(queryClient as never, [{ queryKey: ["resource"] }]),
    ).resolves.toBeUndefined();
    expect(mocks.unstableRethrow).toHaveBeenCalledWith(failure);
  });

  it("builds a stable route identity from every prefetched query", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });

    queryClient.setQueryData(["shares"], []);
    await queryClient
      .fetchQuery({
        queryKey: ["share-networks"],
        queryFn: () => Promise.reject(new Error("Manila unavailable")),
      })
      .catch(() => undefined);

    const { cacheIdentity, state } = dehydrateQueryClient(queryClient);

    expect(state.queries).toHaveLength(1);
    expect(cacheIdentity.split("|")).toEqual(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.queryHash)
        .sort(),
    );
  });

  it("hydrates critical data and reuses an in-flight optional query", async () => {
    const server = makeQueryClient();
    const client = makeQueryClient();
    const imageCatalog = Promise.withResolvers<string[]>();
    const imageKey = ["region", "project", "images"];
    const refetchImages = vi.fn().mockResolvedValue(["duplicate"]);

    await hydrateQueries(
      server,
      [{ queryKey: ["servers"], queryFn: async () => ["instance"] }],
      [{ queryKey: imageKey, queryFn: () => imageCatalog.promise }],
    );

    const { cacheIdentity, state } = dehydrateQueryClient(server);
    expect(cacheIdentity).toContain(JSON.stringify(imageKey));
    hydrate(client, state);
    expect(client.getQueryData(["servers"])).toEqual(["instance"]);
    expect(client.getQueryState(imageKey)?.status).toBe("pending");
    const images = client.fetchQuery({
      queryKey: imageKey,
      queryFn: refetchImages,
    });
    imageCatalog.resolve(["boot image"]);

    await expect(images).resolves.toEqual(["boot image"]);
    expect(refetchImages).not.toHaveBeenCalled();
    expect(client.getQueryData(imageKey)).toEqual(["boot image"]);
  });
});
