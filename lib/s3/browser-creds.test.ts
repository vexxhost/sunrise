import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class S3ProjectRoleUnavailableError extends Error {}

  return {
    ensureActiveProjectS3Credentials: vi.fn(),
    getS3Endpoint: vi.fn(),
    getSession: vi.fn(),
    S3ProjectRoleUnavailableError,
  };
});

vi.mock("@/lib/session", () => ({
  getSession: mocks.getSession,
  normalizeProjectId: (projectId?: string) =>
    projectId?.replace(/-/g, "").toLowerCase() ?? "",
}));

vi.mock("@/lib/s3/endpoint", () => ({
  getS3Endpoint: mocks.getS3Endpoint,
  S3_REGION: "RegionOne",
}));

vi.mock("@/lib/s3/session", () => ({
  ensureActiveProjectS3Credentials:
    mocks.ensureActiveProjectS3Credentials,
  S3ProjectRoleUnavailableError: mocks.S3ProjectRoleUnavailableError,
}));

import { getStsCredentialsForBrowser } from "@/lib/s3/browser-creds";

const scope = { projectId: "projectid", regionId: "RegionOne" };
const credentials = { projectId: scope.projectId };

describe("getStsCredentialsForBrowser", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue({
      projectId: "project-id",
      regionId: "RegionOne",
    });
  });

  it("routes a revoked project role through credential recovery", async () => {
    mocks.ensureActiveProjectS3Credentials.mockRejectedValue(
      new mocks.S3ProjectRoleUnavailableError(),
    );

    await expect(getStsCredentialsForBrowser(scope)).resolves.toEqual({
      ok: false,
      needsAuth: true,
    });
    expect(mocks.getS3Endpoint).not.toHaveBeenCalled();
  });

  it.each([
    { ...scope, projectId: "other-project" },
    { ...scope, regionId: "OtherRegion" },
  ])("rejects a stale browser scope before acquiring credentials: %o", async (staleScope) => {
    await expect(getStsCredentialsForBrowser(staleScope)).resolves.toMatchObject({
      ok: false,
      needsAuth: false,
    });
    expect(mocks.ensureActiveProjectS3Credentials).not.toHaveBeenCalled();
    expect(mocks.getS3Endpoint).not.toHaveBeenCalled();
  });

  it("can recover from an unavailable endpoint on a new request", async () => {
    mocks.ensureActiveProjectS3Credentials.mockResolvedValue(credentials);
    mocks.getS3Endpoint
      .mockRejectedValueOnce(new Error("Fixture catalog unavailable"))
      .mockResolvedValueOnce("https://s3.example.test");
    await expect(getStsCredentialsForBrowser(scope)).resolves.toMatchObject({
      ok: false,
      needsAuth: false,
    });
    await expect(getStsCredentialsForBrowser(scope)).resolves.toEqual({
      ok: true,
      credentials,
      endpoint: "https://s3.example.test",
      region: "RegionOne",
    });
  });
});
