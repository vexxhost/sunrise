import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({
  guardMutationContext: mocks.guard,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));

import {
  listNovaInstanceKeyPairNames,
  listNovaKeyPairTableRows,
} from "./nova-key-pair-read-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "project-a", regionId: "RegionOne" };
function keyPairs(names: string[], next = false) {
  return {
    keypairs: names.map((name) => ({
      keypair: { name, public_key: "not needed in the picker" },
    })),
    keypairs_links: next
      ? [{ rel: "next", href: "https://nova.test/os-keypairs?user_id=other" }]
      : [],
  };
}

describe("Nova instance key pair picker", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
    mocks.enabled.mockReturnValue(true);
  });

  it("returns exact names only across pages and never follows upstream URLs or user filters", async () => {
    mocks.request
      .mockResolvedValueOnce(keyPairs(["none", "office key"], true))
      .mockResolvedValueOnce(keyPairs(["preserve"]));

    await expect(listNovaInstanceKeyPairNames(scope)).resolves.toMatchObject({
      ok: true,
      data: ["none", "office key", "preserve"],
    });
    expect(mocks.guard).toHaveBeenCalledWith(scope);
    const request = {
      serviceType: "compute",
      serviceName: "nova",
      regionId: scope.regionId,
      apiVersion: "compute 2.79",
      errorMode: "throw",
    };
    expect(mocks.request).toHaveBeenNthCalledWith(1, {
      ...request,
      path: "/os-keypairs?limit=1000",
    });
    expect(mocks.request).toHaveBeenNthCalledWith(2, {
      ...request,
      path: "/os-keypairs?limit=1000&marker=office+key",
    });
  });

  it("does not return a partial list when a later page fails", async () => {
    mocks.request
      .mockResolvedValueOnce(keyPairs(["work"], true))
      .mockRejectedValueOnce(new Error("Nova unavailable"));
    await expect(listNovaInstanceKeyPairNames(scope)).rejects.toThrow(
      "Nova unavailable",
    );
  });

  it("distinguishes a successful empty catalog from a failed read", async () => {
    mocks.request
      .mockResolvedValueOnce(keyPairs([]))
      .mockResolvedValueOnce(null);
    await expect(listNovaInstanceKeyPairNames(scope)).resolves.toMatchObject({
      ok: true,
      data: [],
    });
    await expect(listNovaInstanceKeyPairNames(scope)).rejects.toThrow();
  });

  it("does not read Nova if the context changed or Compute is disabled", async () => {
    mocks.guard.mockResolvedValueOnce({
      ok: false,
      result: { ok: false, error: { code: "context-changed" } },
    });
    await expect(listNovaInstanceKeyPairNames(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mocks.enabled.mockReturnValue(false);
    await expect(listNovaInstanceKeyPairNames(scope)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("Nova key pair table", () => {
  const firstKey = {
    name: "office key",
    type: "ssh",
    public_key: "ssh-ed25519 example",
    fingerprint: "first-fingerprint",
  };
  const created_at = "2026-11-25T10:00:00.123456";

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
    mocks.enabled.mockReturnValue(true);
  });

  it("uses the current key's detail creation timestamp and leaves User ID out of the list", async () => {
    mocks.request
      .mockResolvedValueOnce({ keypairs: [{ keypair: firstKey }] })
      .mockResolvedValueOnce({
        keypair: { ...firstKey, created_at, user_id: "owner" },
      });

    const result = await listNovaKeyPairTableRows(scope);
    expect(result).toMatchObject({
      ok: true,
      data: [{ ...firstKey, created_at }],
    });
    if (result.ok) expect(result.data[0]).not.toHaveProperty("user_id");
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "/os-keypairs/office%20key" }),
    );
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("retains a list timestamp without a redundant detail request", async () => {
    mocks.request.mockResolvedValueOnce({
      keypairs: [{ keypair: { ...firstKey, created_at } }],
    });
    await expect(listNovaKeyPairTableRows(scope)).resolves.toMatchObject({
      ok: true,
      data: [{ ...firstKey, created_at }],
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("keeps every listed key if some details are missing, unavailable, or refer to a replacement", async () => {
    const keys = [
      firstKey,
      { ...firstKey, name: "backup" },
      { ...firstKey, name: "replaced" },
    ];
    mocks.request
      .mockResolvedValueOnce({ keypairs: keys.map((keypair) => ({ keypair })) })
      .mockRejectedValueOnce(new OpenStackRequestError(403, "Forbidden"))
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not Found"))
      .mockResolvedValueOnce({
        keypair: {
          ...keys[2],
          fingerprint: "replacement-fingerprint",
          created_at,
        },
      });
    const result = await listNovaKeyPairTableRows(scope);
    expect(result).toMatchObject({ ok: true, data: keys });
    if (result.ok)
      expect(result.data.map((key) => key.created_at)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
  });
});
