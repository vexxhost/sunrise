import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  buildCloudContextSnapshot: vi.fn(),
  getProjects: vi.fn(),
  getRegions: vi.fn(),
  getServiceCatalog: vi.fn(),
  getUserInfo: vi.fn(),
  readPrefs: vi.fn(),
  getSession: vi.fn(),
  takeCloudContextBootstrap: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/cloud-context-bootstrap", () => ({
  takeCloudContextBootstrap: mocks.takeCloudContextBootstrap,
}));
vi.mock("@/lib/cloud-context-snapshot", () => ({
  buildCloudContextSnapshot: mocks.buildCloudContextSnapshot,
}));
vi.mock("@/lib/keystone/queries", () => ({
  getProjects: mocks.getProjects,
  getRegions: mocks.getRegions,
}));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceCatalog: mocks.getServiceCatalog,
}));
vi.mock("@/lib/openstack/keystone-actions", () => ({
  getUserInfo: mocks.getUserInfo,
}));
vi.mock("@/lib/prefs", () => ({ readPrefs: mocks.readPrefs }));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));

import { loadCloudContextUncached } from "@/lib/cloud-context";

const session = {
  projectId: "project-1",
  regionId: "RegionOne",
  keystoneProjectToken: "project-token",
  cloudContextBootstrapId: "bootstrap-id",
  oidcIdentity: {
    displayName: "OIDC Operator",
    preferredUsername: "operator@example.test",
    issuer: "https://identity.example.test/realms/demo",
    subject: "user-one",
  },
};
const projects = [{ id: "project-1", name: "Project One" }];
const regions = [{ id: "RegionOne" }];
const catalog = [{ name: "nova", type: "compute", endpoints: [] }];

describe("cloud context loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(session);
    mocks.readPrefs.mockResolvedValue({ appearance: "dark" });
    mocks.buildCloudContextSnapshot.mockReturnValue({ snapshot: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reuses cold-login discovery without repeating Keystone requests", async () => {
    mocks.takeCloudContextBootstrap.mockReturnValue({
      projects,
      regions,
      catalog,
      userName: "Keystone Operator",
    });

    await expect(loadCloudContextUncached()).resolves.toMatchObject({
      keystoneToken: "project-token",
      catalog,
      appearance: "dark",
    });

    expect(mocks.getProjects).not.toHaveBeenCalled();
    expect(mocks.getRegions).not.toHaveBeenCalled();
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.getServiceCatalog).not.toHaveBeenCalled();
    expect(mocks.readPrefs).toHaveBeenCalledWith({
      issuer: "https://identity.example.test/realms/demo",
      subject: "user-one",
    });
    expect(mocks.buildCloudContextSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        session,
        projects,
        regions,
        userName: "Keystone Operator",
        catalog,
      }),
    );
  });

  it("uses live discovery on warm navigation after the handoff is gone", async () => {
    mocks.takeCloudContextBootstrap.mockReturnValue(undefined);
    mocks.getProjects.mockResolvedValue(projects);
    mocks.getRegions.mockResolvedValue(regions);
    mocks.getServiceCatalog.mockResolvedValue(catalog);

    await loadCloudContextUncached();

    expect(mocks.getProjects).toHaveBeenCalledOnce();
    expect(mocks.getRegions).toHaveBeenCalledOnce();
    expect(mocks.getServiceCatalog).toHaveBeenCalledWith("project-token");
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.buildCloudContextSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ userName: "operator@example.test" }),
    );
  });

  it("passes only the active region's enabled advisory groups to the snapshot", async () => {
    vi.stubEnv("SUNRISE_OPERATOR_ADVISORIES", "networking");
    vi.stubEnv("SUNRISE_OPERATOR_ADVISORIES_REGIONONE", "object-storage");

    await loadCloudContextUncached();
    expect(mocks.buildCloudContextSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ operatorAdvisoryGroups: ["object-storage"] }),
    );

    mocks.getSession.mockResolvedValue({ ...session, regionId: "RegionOther" });
    await loadCloudContextUncached();
    expect(mocks.buildCloudContextSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ operatorAdvisoryGroups: ["networking"] }),
    );
  });

  it("uses an opaque history key stable across scope changes but not across sign-ins", async () => {
    const sameSignIn = { ...session, sessionId: "private-session-one" };
    mocks.getSession.mockResolvedValue(sameSignIn);
    const first = (await loadCloudContextUncached()).operationHistorySessionKey;
    expect(first).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(first).not.toContain(sameSignIn.sessionId);
    mocks.getSession.mockResolvedValue({
      ...sameSignIn, projectId: "project-2", regionId: "RegionTwo", keystoneProjectToken: "rotated-token",
    });
    expect((await loadCloudContextUncached()).operationHistorySessionKey).toBe(first);
    mocks.getSession.mockResolvedValue({ ...sameSignIn, sessionId: "private-session-two" });
    expect((await loadCloudContextUncached()).operationHistorySessionKey).not.toBe(first);
    mocks.getSession.mockResolvedValue({ ...sameSignIn, keystoneProjectToken: undefined });
    expect((await loadCloudContextUncached()).operationHistorySessionKey).toBeUndefined();
  });
});
