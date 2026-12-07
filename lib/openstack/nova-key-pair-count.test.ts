import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ warn: vi.fn() }),
}));

import { loadCurrentUserKeyPairCount } from "./nova-key-pair-count";

const endpoint = "https://nova.example.test/v2.1/scoped-project";
const firstPage = `${endpoint}/os-keypairs?limit=1000`;
const scope = {
  token: "scoped-token",
  regionId: "RegionOne",
  catalog: [
    {
      name: "nova",
      type: "compute",
      endpoints: [
        { interface: "public", region: "RegionOne", url: endpoint },
        {
          interface: "public",
          region: "RegionTwo",
          url: "https://nova-two.example.test/v2.1",
        },
      ],
    },
  ],
};

function list(names: string[], hasNext = false) {
  return Response.json({
    keypairs: names.map((name) => ({ keypair: { name } })),
    ...(hasNext && {
      keypairs_links: [
        { rel: "next", href: "https://other.example.test/?user_id=other-user" },
      ],
    }),
  });
}

describe("current user Nova key pair count", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts every page in the active region without inheriting links or user filters", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(list(["laptop", "office key"], true))
      .mockResolvedValueOnce(list(["backup"], true))
      .mockResolvedValueOnce(list([]));

    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBe(3);
    expect(fetch).toHaveBeenCalledTimes(3);
    const init = {
      cache: "no-store",
      headers: {
        "X-Auth-Token": "scoped-token",
        "OpenStack-API-Version": "compute 2.79",
      },
    };
    expect(fetch).toHaveBeenNthCalledWith(1, firstPage, init);
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `${firstPage}&marker=office+key`,
      init,
    );
    expect(fetch).toHaveBeenNthCalledWith(
      3,
      `${firstPage}&marker=backup`,
      init,
    );
  });

  it("reports zero for a successful empty list", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(list([]));
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBe(0);
  });

  it("does not fetch unscoped or in an unlisted region", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(
      loadCurrentUserKeyPairCount({ ...scope, token: undefined }),
    ).resolves.toBeNull();
    await expect(
      loadCurrentUserKeyPairCount({ ...scope, regionId: "RegionThree" }),
    ).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports unavailable rather than a partial or false zero count", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(list(["laptop"], true))
      .mockRejectedValueOnce(new Error("Service unavailable"))
      .mockResolvedValueOnce(Response.json({ keypairs: [{}] }));
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBeNull();
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBeNull();
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBeNull();
  });

  it("rejects repeating pages and empty pages with another link", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(list(["laptop"], true))
      .mockResolvedValueOnce(list(["laptop"], true))
      .mockResolvedValueOnce(list([], true));
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBeNull();
    await expect(loadCurrentUserKeyPairCount(scope)).resolves.toBeNull();
  });

  it("refreshes an expired session", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 401 }),
    );
    await expect(loadCurrentUserKeyPairCount(scope)).rejects.toThrow(
      "redirect:/auth/refresh",
    );
  });
});
