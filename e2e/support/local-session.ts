import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { sealData } from "iron-session";
import { projectId, projectToken, regionId, unscopedToken } from "./fake-block-storage.mjs";

export const localE2eSessionSecret = "playwright-session-secret-is-local-only";

export async function signInToLocalFixture(context: BrowserContext, baseURL?: string) {
  if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1")
    throw new Error("The fixture session requires the loopback Playwright app");
  const sessionId = randomUUID();
  const now = Date.now();
  const options = { password: localE2eSessionSecret };
  const [session, activity] = await Promise.all([
    sealData({
      sessionId,
      sessionSignedInAt: now,
      sessionLastActivityAt: now,
      projectId,
      regionId,
      keystoneProjectToken: projectToken,
      keystone_unscoped_token: unscopedToken,
      keystoneProjectRoles: [{ id: "fixture-member", name: "member" }],
      oidcIdentity: {
        subject: "block-storage-fixture",
        issuer: "http://127.0.0.1:18888/realms/e2e",
        displayName: "Fixture user",
        identityProvider: "e2e",
      },
    }, options),
    sealData({ sessionId, lastActivityAt: now }, options),
  ]);
  await context.addCookies([
    { name: "sunrise", value: session, url: baseURL, httpOnly: true },
    { name: "sunrise-activity", value: activity, url: baseURL, httpOnly: true },
  ]);
}
