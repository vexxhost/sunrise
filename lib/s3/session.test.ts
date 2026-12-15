import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getActiveS3Credentials: vi.fn(),
  getSunriseOidcConfig: vi.fn(),
  refreshSessionOidcTokens: vi.fn(),
  saveRedisSession: vi.fn(),
  assumeRoleWithIdToken: vi.fn(),
  tryExtractRgwProjectRoles: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/session", () => ({
  getActiveS3Credentials: mocks.getActiveS3Credentials,
  normalizeProjectId: (value?: string) =>
    value?.replaceAll("-", "").toLowerCase() ?? "",
  setS3CredentialsForProject: vi.fn((session, credentials) => {
    session.s3Credentials = credentials;
  }),
}));

vi.mock("@/lib/oidc/session-refresh", () => ({
  refreshSessionOidcTokens: mocks.refreshSessionOidcTokens,
}));

vi.mock("@/lib/oidc/sunrise", () => ({
  getSunriseOidcConfig: mocks.getSunriseOidcConfig,
}));

vi.mock("@/lib/s3/sts", () => ({
  assumeRoleWithIdToken: mocks.assumeRoleWithIdToken,
  tryExtractRgwProjectRoles: mocks.tryExtractRgwProjectRoles,
}));

vi.mock("@/lib/session-store", () => ({
  saveRedisSession: mocks.saveRedisSession,
}));

import {
  ensureActiveProjectS3Credentials,
  refreshActiveProjectS3Credentials,
  S3ProjectRoleUnavailableError,
} from "@/lib/s3/session";
import { metricsRegistry, resetMetricsForTests } from "@/lib/metrics";
import { OidcSessionSupersededError } from "@/lib/oidc/session-authority";

const credentials = {
  accessKeyId: "new-access-key",
  secretAccessKey: "new-secret-key",
  sessionToken: "new-session-token",
  expiration: Date.now() + 3_600_000,
  projectId: "project1",
};

function session(): {
  projectId: string;
  federationIdentityProvider: string;
  keycloakRefreshToken?: string;
  s3ProjectRoles: Record<string, string>;
  oidcSessionGeneration: string;
  regionId: string;
  sessionId: string;
  sessionSignedInAt: number;
  sessionLastActivityAt: number;
  save: ReturnType<typeof vi.fn>;
} {
  const now = Date.now();
  return {
    projectId: "project-1",
    federationIdentityProvider: "demo",
    keycloakRefreshToken: "old-primary-refresh-token",
    s3ProjectRoles: { project1: "arn:aws:iam::account:role/access" },
    oidcSessionGeneration: "generation-1",
    regionId: "RegionOne",
    sessionId: "session-1",
    sessionSignedInAt: now - 1_000,
    sessionLastActivityAt: now - 500,
    save: vi.fn().mockResolvedValue(undefined),
  };
}

describe("Object Storage credential renewal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getActiveS3Credentials.mockReturnValue(undefined);
    mocks.getSunriseOidcConfig.mockReturnValue({
      rgwStsDurationSeconds: 1800,
    });
    mocks.refreshSessionOidcTokens.mockImplementation(async (current) => {
      current.keycloakRefreshToken = "rotated-primary-refresh-token";
      await current.save();
      return {
        access_token: "refreshed-primary-access-token",
        id_token: "refreshed-primary-id-token",
        refresh_token: "rotated-primary-refresh-token",
      };
    });
    mocks.saveRedisSession.mockImplementation(async (current) =>
      current.save(),
    );
    mocks.tryExtractRgwProjectRoles.mockReturnValue({
      project1: "arn:aws:iam::account:role/access",
    });
    mocks.assumeRoleWithIdToken.mockResolvedValue(credentials);
  });

  afterEach(() => {
    resetMetricsForTests();
    vi.unstubAllEnvs();
  });

  it("silently replaces expired STS credentials from the Sunrise OIDC session", async () => {
    const current = session();

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).resolves.toBe(credentials);

    expect(mocks.refreshSessionOidcTokens).toHaveBeenCalledWith(
      current,
      "demo",
    );
    expect(mocks.tryExtractRgwProjectRoles).toHaveBeenCalledWith(
      "refreshed-primary-access-token",
      "refreshed-primary-id-token",
    );
    expect(mocks.assumeRoleWithIdToken).toHaveBeenCalledWith(
      "refreshed-primary-access-token",
      "project1",
      "arn:aws:iam::account:role/access",
      undefined,
      1800,
    );
    expect(current.keycloakRefreshToken).toBe("rotated-primary-refresh-token");
    expect(current.save).toHaveBeenCalledTimes(2);
  });

  it("does not turn a missing project role into another SSO loop", async () => {
    vi.stubEnv("SUNRISE_METRICS_ENABLED", "true");
    resetMetricsForTests();
    const current = session();
    mocks.tryExtractRgwProjectRoles.mockReturnValue({});

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toBeInstanceOf(S3ProjectRoleUnavailableError);
    expect(current.save).toHaveBeenCalledTimes(2);
    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
    const metrics = await metricsRegistry()!.metrics();
    expect(metrics).toContain(
      'sunrise_auth_refreshes_total{outcome="no_role",target="rgw"} 1',
    );
    expect(metrics).not.toContain(
      'sunrise_auth_refreshes_total{outcome="error",target="rgw"}',
    );
  });

  it("persists a rotated refresh token before a later STS failure", async () => {
    const current = session();
    mocks.assumeRoleWithIdToken.mockRejectedValue(
      new Error("STS temporarily unavailable"),
    );

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toThrow("STS temporarily unavailable");

    expect(current.keycloakRefreshToken).toBe("rotated-primary-refresh-token");
    expect(current.save).toHaveBeenCalledOnce();
  });

  it("does not preserve credentials for an old role when STS rejects its replacement", async () => {
    const current = { ...session(), s3Credentials: credentials };
    const newRole = "arn:aws:iam::account:role/new-access";
    mocks.tryExtractRgwProjectRoles.mockReturnValue({ project1: newRole });
    mocks.assumeRoleWithIdToken.mockImplementation(async () => {
      expect(current.s3Credentials).toBeUndefined();
      expect(current.save).toHaveBeenCalledTimes(2);
      throw new Error("STS temporarily unavailable");
    });
    await expect(refreshActiveProjectS3Credentials(current as never)).rejects.toThrow("STS temporarily unavailable");
    expect(current.s3ProjectRoles.project1).toBe(newRole);
    expect(current.s3Credentials).toBeUndefined();
  });

  it("does not merge STS credentials over a completed continuation", async () => {
    const current = session();
    mocks.saveRedisSession.mockImplementation(async (_active, options) => {
      options.validateConflictRetry({
        ...current,
        keycloakRefreshToken: "continuation-refresh-token",
        oidcSessionGeneration: "generation-2",
      });
    });

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toThrow("superseded by a newer OIDC session");

    expect(current.save).toHaveBeenCalledOnce();
  });

  it("does not restore STS credentials for a previously active region", async () => {
    const current = session();
    mocks.saveRedisSession.mockImplementation(async (_active, options) => {
      options.validateConflictRetry({
        ...current,
        regionId: "RegionTwo",
      });
    });

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toThrow("superseded by a newer OIDC session");

    expect(current.save).toHaveBeenCalledOnce();
  });

  it("does not assume a role after role claims conflict with a continuation", async () => {
    const current = session();
    mocks.tryExtractRgwProjectRoles.mockReturnValue({
      project1: "arn:aws:iam::account:role/new-access",
    });
    mocks.saveRedisSession.mockImplementation(async (_active, options) => {
      options.validateConflictRetry({
        ...current,
        oidcSessionContinuation: true,
      });
    });

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toThrow("superseded by a newer OIDC session");

    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
    expect(current.save).toHaveBeenCalledOnce();
  });

  it("does not assume a role after the active project changed", async () => {
    const current = session();
    mocks.refreshSessionOidcTokens.mockImplementation(async (active) => {
      active.projectId = "project-2";
      return {
        access_token: "refreshed-primary-access-token",
        id_token: "refreshed-primary-id-token",
      };
    });

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toThrow("superseded by a newer OIDC session");

    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
  });

  it("returns no credentials when the Sunrise refresh token is unavailable", async () => {
    const current = session();
    delete current.keycloakRefreshToken;

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).resolves.toBeUndefined();
    expect(mocks.refreshSessionOidcTokens).not.toHaveBeenCalled();
    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
  });

  it("returns no credentials when the Sunrise refresh token is rejected", async () => {
    const current = session();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.refreshSessionOidcTokens.mockRejectedValue(
      new Error("invalid_grant"),
    );

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).resolves.toBeUndefined();
    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
  });

  it("propagates refresh supersession without clearing continuation state", async () => {
    const current = session();
    mocks.refreshSessionOidcTokens.mockRejectedValue(
      new OidcSessionSupersededError(
        "The OIDC refresh was superseded by an interactive continuation",
      ),
    );

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).rejects.toBeInstanceOf(OidcSessionSupersededError);
    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
  });

  it("does not renew STS credentials beyond the Sunrise lifetime", async () => {
    const current = session();
    current.sessionSignedInAt = Date.now() - 9 * 60 * 60_000;

    await expect(
      ensureActiveProjectS3Credentials(current as never),
    ).resolves.toBeUndefined();
    expect(mocks.refreshSessionOidcTokens).not.toHaveBeenCalled();
    expect(mocks.assumeRoleWithIdToken).not.toHaveBeenCalled();
  });
});
