import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  request: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mocks.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./request-server", () => ({ openstackRequest: mocks.request }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mocks.mutate }));

import { changeNovaFlavorAccess, listNovaFlavorAccess } from "./nova-flavor-access-actions";
import { OpenStackRequestError } from "./request";

const scope = { projectId: "operator-project", regionId: "RegionOne" };
const flavorId = "10";
const projectId = "demo-project-id";
const grant = { flavor_id: flavorId, tenant_id: projectId };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.guard.mockResolvedValue({ ok: true, context: { scope } });
  mocks.mutate.mockResolvedValue({ ok: true });
});

describe("Nova private flavor access", () => {
  it("reads exact, deduplicated project IDs from Nova", async () => {
    mocks.request.mockResolvedValue({ flavor_access: [grant, grant] });
    await expect(listNovaFlavorAccess(scope, flavorId)).resolves.toMatchObject({
      ok: true,
      data: [projectId],
    });
    expect(mocks.request).toHaveBeenCalledWith({
      serviceType: "compute",
      serviceName: "nova",
      regionId: scope.regionId,
      path: "/flavors/10/os-flavor-access",
      errorMode: "throw",
    });
  });

  it("encodes spaces in legacy flavor IDs without changing the ID", async () => {
    const id = "flavor legacy_1";
    mocks.request.mockResolvedValue({ flavor_access: [{ ...grant, flavor_id: id }] });
    await expect(listNovaFlavorAccess(scope, id)).resolves.toMatchObject({
      ok: true,
      data: [projectId],
    });
    expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/flavors/flavor%20legacy_1/os-flavor-access",
    }));
  });

  it.each([
    ["grant", "addTenantAccess", []],
    ["revoke", "removeTenantAccess", [grant]],
  ] as const)("sends Nova's native %s action after verifying the private resource", async (kind, property, existing) => {
    mocks.request.mockResolvedValue({ flavor_access: existing });
    await expect(changeNovaFlavorAccess(scope, flavorId, { kind, projectId }))
      .resolves.toMatchObject({ ok: true });
    expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      scope,
      apiVersion: "compute 2.7",
      path: "/flavors/10/action",
      method: "POST",
      body: { [property]: { tenant: projectId } },
    }));
  });

  it.each([
    [403, "permission-denied"],
    [404, "not-found"],
  ] as const)("does not mutate when Nova refuses the resource with %i", async (status, code) => {
    mocks.request.mockRejectedValue(new OpenStackRequestError(status, ""));
    await expect(changeNovaFlavorAccess(scope, flavorId, { kind: "grant", projectId }))
      .resolves.toMatchObject({ ok: false, error: { code } });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("refuses a response containing grants for another flavor", async () => {
    mocks.request.mockResolvedValue({ flavor_access: [{ ...grant, flavor_id: "11" }] });
    await expect(listNovaFlavorAccess(scope, flavorId)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid-response" },
    });
  });

  it.each([
    ["grant", [grant]],
    ["revoke", []],
  ] as const)("reports a conflict for a stale %s", async (kind, existing) => {
    mocks.request.mockResolvedValue({ flavor_access: existing });
    await expect(changeNovaFlavorAccess(scope, flavorId, { kind, projectId }))
      .resolves.toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("stops a stale project scope before reading or writing", async () => {
    const result = { ok: false, error: { code: "context-changed" } };
    mocks.guard.mockResolvedValue({ ok: false, result });
    await expect(changeNovaFlavorAccess(scope, flavorId, { kind: "revoke", projectId }))
      .resolves.toBe(result);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("does not probe Compute in a region where it is disabled", async () => {
    mocks.enabled.mockReturnValue(false);
    await expect(listNovaFlavorAccess(scope, flavorId)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects malformed flavor IDs and project IDs before calling Nova", async () => {
    const invalid = { ok: false, error: { code: "validation-failed" } };
    await expect(listNovaFlavorAccess(scope, "..")).resolves.toMatchObject(invalid);
    await expect(changeNovaFlavorAccess(scope, flavorId, { kind: "grant", projectId: "not an ID" }))
      .resolves.toMatchObject(invalid);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("propagates Nova's authentication refresh redirect", async () => {
    mocks.request.mockImplementation(() => redirect("/auth/refresh"));
    await expect(listNovaFlavorAccess(scope, flavorId)).rejects.toMatchObject({
      digest: expect.stringContaining(";/auth/refresh;"),
    });
  });
});
