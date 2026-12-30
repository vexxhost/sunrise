import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  enabled: vi.fn(),
  neutron: vi.fn(),
  designate: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mocks.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mocks.enabled }));
vi.mock("./capabilities-server", () => ({
  discoverNetworkCapabilities: mocks.neutron,
  NEUTRON_REVISION_IF_MATCH_EXTENSION: "revision-if-match",
}));
vi.mock("./designate-server", () => ({ isDesignateAvailable: mocks.designate }));

import { getNovaNetworkingSupport } from "./nova-network-support-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ ok: true, context: { scope, projectToken: "fixture-token" } });
  mocks.enabled.mockReturnValue(true);
  mocks.neutron.mockResolvedValue({ discoveryStatus: "available", extensions: ["revision-if-match"] });
  mocks.designate.mockResolvedValue(true);
});

describe("Nova networking support", () => {
  it("returns only the flags the Networking tab needs", async () => {
    await expect(getNovaNetworkingSupport(scope)).resolves.toMatchObject({
      ok: true,
      data: { designateAvailable: true, revisionPreconditions: true },
    });
    expect(mocks.neutron).toHaveBeenCalledExactlyOnceWith(scope.regionId);
    expect(mocks.designate).toHaveBeenCalledExactlyOnceWith({ regionId: scope.regionId, keystoneProjectToken: "fixture-token" });
  });

  it("does not run discovery for an invalid or changed scope", async () => {
    await expect(getNovaNetworkingSupport({ projectId: "" })).resolves.toMatchObject({ ok: false, error: { code: "validation-failed" } });
    expect(mocks.guard).not.toHaveBeenCalled();
    mocks.guard.mockResolvedValueOnce({ ok: false, result: { ok: false, error: { code: "context-changed" } } });
    await expect(getNovaNetworkingSupport(scope)).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.neutron).not.toHaveBeenCalled();
    expect(mocks.designate).not.toHaveBeenCalled();
  });

  it("skips discovery in a region where Networking is disabled", async () => {
    mocks.enabled.mockReturnValue(false);
    await expect(getNovaNetworkingSupport(scope)).resolves.toMatchObject({
      ok: true, data: { designateAvailable: false, revisionPreconditions: false },
    });
    expect(mocks.neutron).not.toHaveBeenCalled();
    expect(mocks.designate).not.toHaveBeenCalled();
  });
});
