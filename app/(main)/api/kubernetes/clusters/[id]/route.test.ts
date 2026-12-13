import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ remove: vi.fn() }));
vi.mock("@/lib/openstack/magnum-cluster-delete.server", () => ({
  deleteMagnumCluster: mock.remove,
}));

import { DELETE } from "./route";

const id = "746e779a-751a-456b-a3e9-c883d734946f";
const scope = { projectId: "project-a", regionId: "RegionOne" };
const path = `http://localhost/api/kubernetes/clusters/${id}`;

function request(origin: string | null, body: unknown = scope) {
  const headers = new Headers({ "content-type": "application/json" });
  if (origin) headers.set("origin", origin);
  return DELETE(new NextRequest(path, {
    method: "DELETE", headers, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id }) });
}

describe("Magnum cluster delete endpoint", () => {
  beforeEach(() => vi.resetAllMocks());

  it("returns an acceptance, not a completion, with the exact receipt", async () => {
    const accepted = {
      ok: true, status: "success", data: { clusterId: id, canVerifyFailure: true },
      scope, requestId: "req-delete", message: "Cluster deletion started.",
    };
    mock.remove.mockResolvedValue(accepted);
    const response = await request("http://localhost");
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual(accepted);
    expect(mock.remove).toHaveBeenCalledExactlyOnceWith(scope, id);
  });

  it.each([null, "https://other.example.test"])("rejects origin %s", async (origin) => {
    expect((await request(origin)).status).toBe(403);
    expect(mock.remove).not.toHaveBeenCalled();
  });

  it("rejects invalid scope before the mutation", async () => {
    expect((await request("http://localhost", { projectId: 1 })).status).toBe(400);
    expect(mock.remove).not.toHaveBeenCalled();
  });

  it("returns the caller's scoped error without reporting acceptance", async () => {
    const result = {
      ok: false, status: "error", scope,
      error: { code: "context-changed", message: "Project changed.", retryable: true },
    };
    mock.remove.mockResolvedValue(result);
    const response = await request("http://localhost");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(result);
  });
});
