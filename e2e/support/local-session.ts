import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { sealData } from "iron-session";
import {
  projectId,
  projectToken,
  regionId,
  unscopedToken,
} from "./fake-block-storage.mjs";
import {
  transferRecipientId,
  transferRecipientToken,
  transferRecipientReaderToken,
  transferRecipientUnscopedToken,
} from "./fake-cinder-transfers.mjs";

export const localE2eSessionSecret = "playwright-session-secret-is-local-only";

export async function signInToLocalFixture(
  context: BrowserContext,
  baseURL?: string,
  identity: "member" | "transfer-recipient" | "transfer-reader" = "member",
) {
  if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1")
    throw new Error("The fixture session requires the loopback Playwright app");
  const sessionId = randomUUID();
  const now = Date.now();
  const options = { password: localE2eSessionSecret };
  const recipient = identity !== "member";
  const role = identity === "transfer-reader" ? "reader" : "member";
  const [session, activity] = await Promise.all([
    sealData(
      {
        sessionId,
        sessionSignedInAt: now,
        sessionLastActivityAt: now,
        projectId: recipient ? transferRecipientId : projectId,
        regionId,
        keystoneProjectToken:
          identity === "transfer-reader"
            ? transferRecipientReaderToken
            : recipient
              ? transferRecipientToken
              : projectToken,
        keystone_unscoped_token: recipient
          ? transferRecipientUnscopedToken
          : unscopedToken,
        keystoneProjectRoles: [{ id: `fixture-${role}`, name: role }],
        oidcIdentity: {
          subject: "block-storage-fixture",
          issuer: "http://127.0.0.1:18888/realms/e2e",
          displayName: "Fixture user",
          identityProvider: "e2e",
        },
      },
      options,
    ),
    sealData({ sessionId, lastActivityAt: now }, options),
  ]);
  await context.addCookies([
    { name: "sunrise", value: session, url: baseURL, httpOnly: true },
    { name: "sunrise-activity", value: activity, url: baseURL, httpOnly: true },
  ]);
}
