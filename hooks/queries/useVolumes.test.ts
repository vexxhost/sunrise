import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/openstack/actions", () => ({
  openstack: vi.fn(),
}));

import { openstack } from "@/lib/openstack/actions";
import {
  snapshotQueryOptions,
  volumeQueryOptions,
  volumeTypesQueryOptions,
} from "@/hooks/queries/useVolumes";

const mockedOpenstack = vi.mocked(openstack);

describe("Cinder detail query options", () => {
  beforeEach(() => {
    mockedOpenstack.mockReset();
  });

  it("includes the negotiated microversion in volume requests and cache keys", async () => {
    mockedOpenstack.mockResolvedValueOnce({ volume: { id: "volume-a" } });
    const query = volumeQueryOptions(
      "RegionOne",
      "project-a",
      "volume-a",
      "volume 3.65",
    );

    await (query.queryFn as () => Promise<unknown>)();

    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-a",
      "volume",
      "volume-a",
      "volume 3.65",
    ]);
    expect(mockedOpenstack).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "volume 3.65" }),
    );
  });

  it("includes the negotiated microversion in snapshot requests and cache keys", async () => {
    mockedOpenstack.mockResolvedValueOnce({ snapshot: { id: "snapshot-a" } });
    const query = snapshotQueryOptions(
      "RegionOne",
      "project-a",
      "snapshot-a",
      "volume 3.64",
    );

    await (query.queryFn as () => Promise<unknown>)();

    expect(query.queryKey).toEqual([
      "RegionOne",
      "project-a",
      "snapshot",
      "snapshot-a",
      "volume 3.64",
    ]);
    expect(mockedOpenstack).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: "volume 3.64" }),
    );
  });
});

describe("Cinder volume type query options", () => {
  beforeEach(() => {
    mockedOpenstack.mockReset();
  });

  it("keeps strict and permissive catalog reads separate in the query cache", async () => {
    const permissive = volumeTypesQueryOptions("RegionOne", "project-a");
    const strict = volumeTypesQueryOptions("RegionOne", "project-a", "throw");
    expect(strict.queryKey).toEqual([...permissive.queryKey, "verified"]);
    mockedOpenstack.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Cinder unavailable"));
    await expect((permissive.queryFn as () => Promise<unknown>)()).resolves.toEqual([]);
    await expect((strict.queryFn as () => Promise<unknown>)()).rejects.toThrow("Cinder unavailable");
    expect(mockedOpenstack).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: "/types", errorMode: "return-null" }));
    expect(mockedOpenstack).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: "/types", errorMode: "throw" }));
  });

  it("distinguishes an empty catalog from a missing or malformed response", async () => {
    const strict = volumeTypesQueryOptions("RegionOne", "project-a", "throw");
    mockedOpenstack.mockResolvedValueOnce({ volume_types: [] }).mockResolvedValueOnce(null).mockResolvedValueOnce({ volume_types: {} });
    await expect((strict.queryFn as () => Promise<unknown>)()).resolves.toEqual([]);
    await expect((strict.queryFn as () => Promise<unknown>)()).rejects.toThrow("Could not load volume types");
    await expect((strict.queryFn as () => Promise<unknown>)()).rejects.toThrow("Could not load volume types");
  });
});
